#include "who-core.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <ctime>
#include <cstdio>
#include <cstring>
#include <functional>
#include <map>
#include <mutex>
#include <thread>

#ifdef __linux__
#include <sys/resource.h>
#include <sys/syscall.h>
#include <unistd.h>
#endif

#include "ggml.h"
#include "llama.h"
#include "nlohmann/json.hpp"

using json = nlohmann::json;

static std::once_flag backend_once;
static const int MAX_TOKENS = 4096;

// Milliseconds this thread has worked. It takes part in the reading from beginning to end.
static double work_ms() {
    timespec t;
#ifdef CLOCK_THREAD_CPUTIME_ID
    if (clock_gettime(CLOCK_THREAD_CPUTIME_ID, &t) == 0) return t.tv_sec * 1e3 + t.tv_nsec / 1e6;
#endif
    return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

// ---- loading -------------------------------------------------------------------------------------------------------

// The last layers stand at the end of the model's file: half precision numbers (wq and wm interleaved row by row, b, w2,
// b2), then the size of a word's vector (uint32), the bytes of numbers (uint32) and "BOOKDEN1".
static bool load_head(BookdenWho * h, const char * path, std::string & err) {
    err = "the model's file isn't whole";
    FILE * f = fopen(path, "rb");
    if (!f) return false;
    struct Close { FILE * f; ~Close() { fclose(f); } } close{f};
    uint32_t meta[2];
    char magic[8];
    if (fseek(f, -16, SEEK_END) || fread(meta, 4, 2, f) != 2 || fread(magic, 1, 8, f) != 8 || memcmp(magic, "BOOKDEN1", 8) != 0) return false;
    const size_t m = 2 * (size_t) meta[0]; // the first and the last word of a span, side by side
    const size_t n = m * 2 * m + m + m + 1;
    if ((int) meta[0] != h->n_embd || meta[1] != n * 2) return false;
    std::vector<ggml_fp16_t> half(n);
    if (fseek(f, -16 - (long) (n * 2), SEEK_END) || fread(half.data(), 2, n, f) != n) return false;
    h->wq.resize(m * m);
    h->wm.resize(m * m);
    h->b.resize(m);
    h->w2.resize(m);
    const ggml_fp16_t * p = half.data();
    for (size_t i = 0; i < m; i++) {
        ggml_fp16_to_fp32_row(p, h->wq.data() + i * m, (int64_t) m);
        ggml_fp16_to_fp32_row(p + m, h->wm.data() + i * m, (int64_t) m);
        p += 2 * m;
    }
    ggml_fp16_to_fp32_row(p, h->b.data(), (int64_t) m);
    ggml_fp16_to_fp32_row(p + m, h->w2.data(), (int64_t) m);
    h->b2 = ggml_fp16_to_fp32(p[2 * m]);
    err.clear();
    return true;
}

BookdenWho * bookden_who_load(const char * path, int n_threads, std::string & err) {
    std::call_once(backend_once, [] { llama_backend_init(); });
    llama_model_params mp = llama_model_default_params();
    mp.n_gpu_layers = 0;
    llama_model * model = llama_model_load_from_file(path, mp);
    if (!model) {
        err = "couldn't load the model";
        return nullptr;
    }
    auto * h = new BookdenWho();
    h->model = model;
    h->vocab = llama_model_get_vocab(model);
    h->n_embd = llama_model_n_embd(model);
    h->n_threads = std::max(1, n_threads);
    if (!load_head(h, path, err)) {
        bookden_who_free(h);
        return nullptr;
    }
    return h;
}

// Asked after every step of the reading: whether to stop there.
static bool cancelled(void * data) {
    return static_cast<BookdenWho *>(data)->cancel.load();
}

// Room for a passage of n tokens (it has to be read in one go).
static bool make_room(BookdenWho * h, int n) {
    if (h->ctx && n <= h->n_ctx) return true;
    if (h->ctx) llama_free(h->ctx);
    h->ctx = nullptr;
    const int size = std::min(MAX_TOKENS, (n + 255) / 256 * 256);
    llama_context_params cp = llama_context_default_params();
    cp.n_ctx = cp.n_batch = cp.n_ubatch = (uint32_t) size;
    cp.n_seq_max = 1;
    cp.embeddings = true;
    cp.pooling_type = LLAMA_POOLING_TYPE_NONE;
    cp.flash_attn_type = LLAMA_FLASH_ATTN_TYPE_ENABLED;
    cp.n_threads = cp.n_threads_batch = h->n_threads;
    cp.no_perf = true;
    cp.abort_callback = cancelled;
    cp.abort_callback_data = h;
    h->ctx = llama_init_from_model(h->model, cp);
    h->n_ctx = h->ctx ? size : 0;
    return h->ctx != nullptr;
}

// ---- reading a passage -----------------------------------------------------------------------------------------------

typedef std::pair<int, int> Span;

static float gelu(float x) { // with an erf good to 1e-7 (Abramowitz and Stegun 7.1.26)
    const float z = std::fabs(x) * 0.70710678f;
    const float t = 1.0f / (1.0f + 0.3275911f * z);
    const float e = 1.0f - (((((1.061405429f * t - 1.453152027f) * t) + 1.421413741f) * t - 0.284496736f) * t + 0.254829592f) * t * std::exp(-z * z);
    return 0.5f * x * (1.0f + (x < 0 ? -e : e));
}

static float dot(const float * a, const float * b, size_t n) {
    float s[8] = {0};
    size_t i = 0;
    for (; i + 8 <= n; i += 8) for (int k = 0; k < 8; k++) s[k] += a[i + k] * b[i + k];
    float r = 0;
    for (float x : s) r += x;
    for (; i < n; i++) r += a[i] * b[i];
    return r;
}

static double log_sum(const std::vector<float> & l) {
    if (l.empty()) return -99;
    const float top = *std::max_element(l.begin(), l.end());
    double s = 0;
    for (float x : l) s += std::exp((double) x - top);
    return top + std::log(s);
}

static double round3(double x) { return std::round(x * 1000) / 1000; }

static bool read_passage(BookdenWho * h, const std::string & request, std::string & answer, std::string & err, BookdenWhoStats * stats) {
    const json r = json::parse(request);
    const std::string & text = r.at("t").get_ref<const std::string &>();
    const json & qs = r.at("q");
    const json & ms = r.at("m");

    int n = -llama_tokenize(h->vocab, text.data(), (int32_t) text.size(), nullptr, 0, true, false);
    if (n <= 0) { err = "nothing to read"; return false; }
    if (n > MAX_TOKENS) { err = "the passage is too long"; return false; }
    std::vector<llama_token> toks(n);
    if (llama_tokenize(h->vocab, text.data(), (int32_t) text.size(), toks.data(), n, true, false) != n) { err = "couldn't read the passage"; return false; }
    if (!make_room(h, n)) { err = "couldn't make room for the model"; return false; }

    // where the words and the tokens stand in the text, and so the tokens each word begins and ends with
    std::vector<Span> words;
    for (size_t i = 0; i < text.size();) {
        if (text[i] == ' ' || text[i] == '\n') { i++; continue; }
        size_t j = i;
        while (j < text.size() && text[j] != ' ' && text[j] != '\n') j++;
        words.push_back({(int) i, (int) j});
        i = j;
    }
    std::vector<Span> of(words.size(), {-1, -1});
    int pos = 0;
    size_t w = 0;
    for (int i = 0; i < n; i++) {
        if (llama_vocab_is_control(h->vocab, toks[i])) continue;
        char buf[512];
        const int len = std::max(0, llama_token_to_piece(h->vocab, toks[i], buf, sizeof buf, 0, false));
        const int from = pos;
        pos += len;
        while (w < words.size() && words[w].second <= from) w++;
        for (size_t k = w; k < words.size() && words[k].first < pos; k++) {
            if (of[k].first < 0) of[k].first = i;
            of[k].second = i;
        }
    }
    auto tokens = [&](const json & x) -> Span {
        const int a = x.at(0).get<int>();
        const int z = x.at(1).get<int>() - 1;
        if (a < 0 || z < a || z >= (int) of.size() || of[a].first < 0 || of[z].second < 0) return {-1, -1};
        return {of[a].first, of[z].second};
    };
    std::vector<Span> qspan, mspan;
    for (const auto & x : qs) qspan.push_back(tokens(x));
    for (const auto & x : ms) mspan.push_back(tokens(x));

    // the whole passage at once
    if (h->cancel) { err = "cancelled"; return false; }
    const double t0 = work_ms();
    llama_set_n_threads(h->ctx, h->n_threads, h->n_threads);
    llama_batch batch = llama_batch_init(n, 0, 1);
    batch.n_tokens = n;
    for (int i = 0; i < n; i++) {
        batch.token[i] = toks[i];
        batch.pos[i] = i;
        batch.n_seq_id[i] = 1;
        batch.seq_id[i][0] = 0;
        batch.logits[i] = 0;
    }
    for (const auto * v : {&qspan, &mspan}) for (const Span & x : *v) if (x.first >= 0) batch.logits[x.first] = batch.logits[x.second] = 1;
    const int rc = llama_encode(h->ctx, batch);
    llama_batch_free(batch);
    if (rc != 0 || h->cancel) { err = h->cancel ? "cancelled" : "couldn't read the passage (" + std::to_string(rc) + ")"; return false; }

    // its last layers: each piece of speech with each place where somebody is named
    const size_t H = (size_t) h->n_embd;
    const size_t M = 2 * H;
    auto half = [&](const Span & x, const std::vector<float> & m) {
        std::vector<float> v(M), o(M, 0.f);
        if (x.first < 0) return o;
        memcpy(v.data(), llama_get_embeddings_ith(h->ctx, x.first), H * sizeof(float));
        memcpy(v.data() + H, llama_get_embeddings_ith(h->ctx, x.second), H * sizeof(float));
        for (size_t i = 0; i < M; i++) o[i] = dot(m.data() + i * M, v.data(), M);
        return o;
    };
    // (these go over a few hundred small steps: shared out over the threads)
    std::vector<std::vector<float>> Q(qspan.size()), P(mspan.size());
    std::vector<json> rows(qspan.size());
    std::vector<double> he(qspan.size(), 0);
    auto share = [&](size_t count, const std::function<void(size_t)> & job) {
        std::atomic<size_t> next{0};
        std::vector<std::thread> pool;
        auto run = [&] { for (size_t i; (i = next++) < count && !h->cancel;) job(i); };
        for (int t = 1; t < h->n_threads; t++) pool.emplace_back(run);
        run();
        for (auto & t : pool) t.join();
    };
    share(Q.size() + P.size(), [&](size_t i) { if (i < Q.size()) Q[i] = half(qspan[i], h->wq); else P[i - Q.size()] = half(mspan[i - Q.size()], h->wm); });
    share(Q.size(), [&](size_t i) {
        std::map<int, std::vector<float>> by;
        if (qspan[i].first >= 0) {
            std::vector<float> z(M);
            for (size_t k = 0; k < P.size(); k++) {
                if (mspan[k].first < 0) continue;
                for (size_t j = 0; j < M; j++) z[j] = gelu(Q[i][j] + P[k][j] + h->b[j]);
                by[ms[k].at(2).get<int>()].push_back(dot(z.data(), h->w2.data(), M) + h->b2);
            }
        }
        std::vector<std::pair<double, int>> l;
        for (const auto & x : by) if (x.first >= 0) l.push_back({log_sum(x.second), x.first});
        std::sort(l.begin(), l.end(), [](const std::pair<double, int> & a, const std::pair<double, int> & b) { return a.first > b.first; });
        if (l.size() > 16) l.resize(16);
        json row = json::array();
        for (const auto & x : l) row.push_back({x.second, round3(x.first)});
        rows[i] = std::move(row);
        he[i] = round3((by.count(-1) ? log_sum(by[-1]) : -6.0) - (by.count(-2) ? log_sum(by[-2]) : -6.0));
    });
    if (h->cancel) { err = "cancelled"; return false; }

    json out = {{"q", json::array()}, {"s", rows}, {"g", he}};
    for (const auto & x : qs) out["q"].push_back(x.at(2));
    answer = out.dump();
    if (stats) {
        stats->tokens = n;
        stats->ms = work_ms() - t0;
    }
    return true;
}

bool bookden_who_read(BookdenWho * h, const std::string & request, std::string & answer, std::string & err, BookdenWhoStats * stats) {
    // in a thread of its own at the lowest priority: the threads it starts take over its priority
    bool ok = false;
    std::thread([&] {
#ifdef __linux__
        setpriority(PRIO_PROCESS, (id_t) syscall(SYS_gettid), 19);
#endif
        try {
            ok = read_passage(h, request, answer, err, stats);
        } catch (const std::exception & e) {
            err = e.what();
        }
    }).join();
    return ok;
}

// ---- who says what ---------------------------------------------------------------------------------------------------

// Chances with their logarithms. Nothing here is a rule about words: only what follows from the model's own scores.
static const double FLOOR = 9; // no candidate is less likely than this (e^-9)
static const double CHANGE = 4; // the cost of somebody else speaking within one paragraph, without a break
static const double GIRL = 5.5; // "the girl" is somebody named when the name itself scores this high for her lines
static const double MOTHER = 7; // and "his mother"

std::string bookden_who_decide(const std::string & request, std::string & err) {
    json r;
    try {
        r = json::parse(request);
    } catch (const std::exception & e) {
        err = e.what();
        return "";
    }
    const json & people = r.at("people");
    const std::vector<int> turns = r.at("turns").get<std::vector<int>>();
    const int n = (int) turns.size();
    const int np = (int) people.size();
    std::vector<std::string> g(np);
    std::vector<int> role(np);
    for (int i = 0; i < np; i++) {
        g[i] = people[i].value("g", "");
        role[i] = people[i].value("r", 0);
    }
    typedef std::vector<std::pair<int, double>> Scores; // person, score, best first
    std::vector<Scores> s(n);
    std::vector<double> he(n, 0);
    for (const auto & a : r.at("answers")) {
        if (!a.is_object()) continue; // a passage that couldn't be read
        for (size_t k = 0; k < a.at("q").size(); k++) {
            const int q = a["q"][k].get<int>();
            if (q < 0 || q >= n) continue;
            s[q].clear();
            for (const auto & x : a.at("s")[k]) { const int p = x.at(0).get<int>(); if (p >= 0 && p < np) s[q].push_back({p, x.at(1).get<double>()}); }
            he[q] = a.at("g")[k].get<double>();
        }
    }

    // 1. a man or a woman, when the name doesn't say: whether the model ties the person's lines to "he" or to "she"
    std::vector<double> sum(np, 0);
    std::vector<int> count(np, 0);
    for (int q = 0; q < n; q++) {
        if (s[q].empty()) continue;
        sum[s[q][0].first] += std::max(-4.0, std::min(4.0, he[q]));
        count[s[q][0].first]++;
    }
    for (int i = 0; i < np; i++) if (g[i].empty() && count[i] && std::fabs(sum[i] / count[i]) > 0.7) g[i] = sum[i] > 0 ? "m" : "f";

    // 2. each speech: the likeliest person for all its pieces, or a change of speaker where the scores insist on one
    std::vector<int> who(n, -1);
    std::vector<double> sure(n, 0);
    for (int a = 0; a < n;) {
        int z = a;
        std::vector<int> l; // the pieces with scores
        for (; z < n && turns[z] == turns[a]; z++) if (!s[z].empty()) l.push_back(z);
        std::vector<int> cand;
        for (int q : l) for (const auto & x : s[q]) if (std::find(cand.begin(), cand.end(), x.first) == cand.end()) cand.push_back(x.first);
        const size_t nc = cand.size();
        std::vector<std::vector<double>> p(l.size(), std::vector<double>(nc, -FLOOR));
        for (size_t i = 0; i < l.size(); i++) {
            const Scores & x = s[l[i]];
            double sumexp = 0;
            for (const auto & y : x) sumexp += std::exp(y.second - x[0].second);
            for (const auto & y : x) {
                const size_t c = std::find(cand.begin(), cand.end(), y.first) - cand.begin();
                p[i][c] = std::max(-FLOOR, y.second - x[0].second - std::log(sumexp));
            }
        }
        std::vector<std::vector<int>> from(l.size(), std::vector<int>(nc, 0));
        std::vector<double> best(nc, 0);
        for (size_t i = 0; i < l.size(); i++) {
            const size_t top = i ? std::max_element(best.begin(), best.end()) - best.begin() : 0;
            std::vector<double> now(nc);
            for (size_t c = 0; c < nc; c++) {
                const bool stay = !i || best[c] >= best[top] - CHANGE;
                from[i][c] = (int) (stay ? c : top);
                now[c] = p[i][c] + (!i ? 0 : stay ? best[c] : best[top] - CHANGE);
            }
            best = now;
        }
        if (nc) {
            int c = (int) (std::max_element(best.begin(), best.end()) - best.begin());
            for (size_t i = l.size(); i-- > 0;) {
                who[l[i]] = cand[c];
                sure[l[i]] = std::exp(p[i][c]);
                c = from[i][c];
            }
            // a piece the model didn't see (the middle of a long letter) is said by whoever spoke last before it
            for (int q = a, last = l[0]; q < z; q++) { if (who[q] >= 0) last = q; else { who[q] = who[last]; sure[q] = sure[last]; } }
        }
        a = z;
    }

    // 3. "the girl" gets her name, when the model gives one name a high score of its own for all her lines
    for (int i = 0; i < np; i++) {
        if (!role[i]) continue;
        std::map<int, std::pair<double, double>> of; // name -> its chance among the names, its score
        int lines = 0;
        for (int q = 0; q < n; q++) {
            if (who[q] != i || s[q].empty()) continue;
            lines++;
            double sumexp = 0, top = -99;
            for (const auto & x : s[q]) if (!role[x.first] && (g[x.first].empty() || g[i].empty() || g[x.first] == g[i])) top = std::max(top, x.second);
            for (const auto & x : s[q]) if (!role[x.first] && (g[x.first].empty() || g[i].empty() || g[x.first] == g[i])) sumexp += std::exp(x.second - top);
            for (const auto & x : s[q]) {
                if (role[x.first] || !(g[x.first].empty() || g[i].empty() || g[x.first] == g[i])) continue;
                auto & o = of[x.first];
                o.first += std::max(0.0, FLOOR + x.second - top - std::log(sumexp));
                o.second += x.second;
            }
        }
        for (const auto & x : of) {
            if (x.second.first / lines > FLOOR - 0.5 && x.second.second / lines > (role[i] == 2 ? MOTHER : GIRL)) {
                for (int q = 0; q < n; q++) if (who[q] == i) who[q] = x.first;
                break;
            }
        }
    }
    for (double & x : sure) x = std::round(x * 100) / 100;
    return json({{"who", who}, {"p", sure}, {"g", g}}).dump();
}

// ---- the rest -----------------------------------------------------------------------------------------------------------

void bookden_who_cancel(BookdenWho * h) {
    if (h) h->cancel = true;
}

void bookden_who_arm(BookdenWho * h) {
    if (h) h->cancel = false;
}

void bookden_who_threads(BookdenWho * h, int n) {
    if (h && n > 0) h->n_threads = n;
}

void bookden_who_free(BookdenWho * h) {
    if (!h) return;
    if (h->ctx) llama_free(h->ctx);
    if (h->model) llama_model_free(h->model);
    delete h;
}
