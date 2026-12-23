// Bookden's on-phone model bridge, run on a computer: llm-test <model.gguf> <prompt.txt> [grammar.gbnf] [max_tokens]
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <sstream>
#include <thread>

#include "llm-core.h"

static std::string slurp(const char * p) {
    std::ifstream f(p);
    std::stringstream s;
    s << f.rdbuf();
    return s.str();
}

int main(int argc, char ** argv) {
    if (argc < 3) return 2;
    std::string err;
    const char * want = getenv("BOOKDEN_THREADS");
    int threads = want ? atoi(want) : (int) std::thread::hardware_concurrency();
    BookdenLlm * h = bookden_llm_load(argv[1], 4096, threads, err);
    if (!h) {
        fprintf(stderr, "load failed: %s\n", err.c_str());
        return 1;
    }
    std::string out;
    BookdenLlmStats st;
    bool ok = bookden_llm_run(h, slurp(argv[2]), argc > 3 ? slurp(argv[3]) : "", argc > 4 ? atoi(argv[4]) : 200, out, err, &st);
    if (!ok) fprintf(stderr, "run failed: %s\n", err.c_str());
    printf("%s\n", out.c_str());
    fprintf(stderr, "prompt %d tokens in %.0f ms (%.1f t/s), made %d tokens in %.0f ms (%.1f t/s)\n", st.prompt_tokens, st.prompt_ms,
            st.prompt_tokens * 1000.0 / std::max(1.0, st.prompt_ms), st.gen_tokens, st.gen_ms, st.gen_tokens * 1000.0 / std::max(1.0, st.gen_ms));
    bookden_llm_free(h);
    return ok ? 0 : 1;
}
