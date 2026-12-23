#include "llm-core.h"

#include <algorithm>
#include <chrono>
#include <mutex>
#include <thread>
#include <vector>

#include "llama.h"

#if defined(__clang__) || defined(__GNUC__)
#pragma GCC diagnostic ignored "-Wdeprecated-declarations"
#endif

static std::once_flag backend_once;

static double ms_since(std::chrono::steady_clock::time_point t0) {
    return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
}

// Between two steps no thread is working, so waiting here costs nothing.
static void wait_while_held(BookdenLlm * h) {
    while (h->hold && !h->cancel) std::this_thread::sleep_for(std::chrono::milliseconds(12));
}

BookdenLlm * bookden_llm_load(const char * path, int n_ctx, int n_threads, std::string & err) {
    std::call_once(backend_once, [] { llama_backend_init(); });
    llama_model_params mp = llama_model_default_params();
    mp.n_gpu_layers = 0;
    llama_model * model = llama_model_load_from_file(path, mp);
    if (!model) {
        err = "couldn't load the model";
        return nullptr;
    }
    auto * h = new BookdenLlm();
    h->model = model;
    h->vocab = llama_model_get_vocab(model);
    llama_context_params cp = llama_context_default_params();
    cp.n_ctx = (uint32_t) std::max(512, n_ctx);
    cp.n_batch = (uint32_t) h->n_batch;
    cp.n_ubatch = (uint32_t) h->n_batch;
    cp.n_threads = std::max(1, n_threads);
    cp.n_threads_batch = std::max(1, n_threads);
    cp.no_perf = true;
    cp.abort_callback = [](void * data) { return static_cast<BookdenLlm *>(data)->cancel.load(); };
    cp.abort_callback_data = h;
    h->ctx = llama_init_from_model(model, cp);
    if (!h->ctx) {
        err = "couldn't make room for the model";
        llama_model_free(model);
        delete h;
        return nullptr;
    }
    h->n_ctx = (int) llama_n_ctx(h->ctx);
    return h;
}

bool bookden_llm_run(BookdenLlm * h, const std::string & prompt, const std::string & grammar, int max_tokens,
                     std::string & out, std::string & err, BookdenLlmStats * stats) {
    out.clear();
    llama_memory_clear(llama_get_memory(h->ctx), true);

    // the prompt carries the chat format's special tokens (<|im_start|> ...), so they are parsed as such
    int n = -llama_tokenize(h->vocab, prompt.data(), (int32_t) prompt.size(), nullptr, 0, false, true);
    if (n <= 0) {
        err = "empty prompt";
        return false;
    }
    std::vector<llama_token> toks(n);
    if (llama_tokenize(h->vocab, prompt.data(), (int32_t) prompt.size(), toks.data(), n, false, true) != n) {
        err = "couldn't read the prompt";
        return false;
    }
    if (n + max_tokens > h->n_ctx) {
        err = "prompt too long";
        return false;
    }
    auto t0 = std::chrono::steady_clock::now();
    for (int i = 0; i < n; i += h->n_step) {
        wait_while_held(h);
        if (h->cancel) {
            err = "cancelled";
            return false;
        }
        int m = std::min(h->n_step, n - i);
        int rc = llama_decode(h->ctx, llama_batch_get_one(toks.data() + i, m));
        if (rc != 0) {
            err = h->cancel ? "cancelled" : "couldn't read the prompt (" + std::to_string(rc) + ")";
            return false;
        }
    }
    if (stats) {
        stats->prompt_tokens = n;
        stats->prompt_ms = ms_since(t0);
    }

    llama_sampler_chain_params sp = llama_sampler_chain_default_params();
    sp.no_perf = true;
    llama_sampler * chain = llama_sampler_chain_init(sp);
    if (!grammar.empty()) {
        llama_sampler * g = llama_sampler_init_grammar(h->vocab, grammar.c_str(), "root");
        if (!g) {
            llama_sampler_free(chain);
            err = "bad grammar";
            return false;
        }
        llama_sampler_chain_add(chain, g);
    }
    llama_sampler_chain_add(chain, llama_sampler_init_greedy());

    auto t1 = std::chrono::steady_clock::now();
    int made = 0;
    bool ok = true;
    for (; made < max_tokens; made++) {
        wait_while_held(h);
        if (h->cancel) {
            err = "cancelled";
            ok = false;
            break;
        }
        llama_token t = llama_sampler_sample(chain, h->ctx, -1);
        if (llama_vocab_is_eog(h->vocab, t)) break;
        char buf[256];
        int len = llama_token_to_piece(h->vocab, t, buf, sizeof buf, 0, false);
        if (len > 0) out.append(buf, (size_t) len);
        int rc = llama_decode(h->ctx, llama_batch_get_one(&t, 1));
        if (rc != 0) {
            err = h->cancel ? "cancelled" : "couldn't continue (" + std::to_string(rc) + ")";
            ok = false;
            break;
        }
    }
    llama_sampler_free(chain);
    if (stats) {
        stats->gen_tokens = made;
        stats->gen_ms = ms_since(t1);
    }
    return ok;
}

void bookden_llm_cancel(BookdenLlm * h) {
    if (h) h->cancel = true;
}

void bookden_llm_arm(BookdenLlm * h) {
    if (h) h->cancel = false;
}

void bookden_llm_hold(BookdenLlm * h, bool on) {
    if (h) h->hold = on;
}

void bookden_llm_threads(BookdenLlm * h, int n) {
    if (h && n > 0) llama_set_n_threads(h->ctx, n, n);
}

void bookden_llm_free(BookdenLlm * h) {
    if (!h) return;
    if (h->ctx) llama_free(h->ctx);
    if (h->model) llama_model_free(h->model);
    delete h;
}
