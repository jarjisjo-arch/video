// The engine that works out who speaks (native/who/who-core.cpp), run on a computer:
//   who-test <model> [threads] < requests > answers
// A request is one line of JSON, and so is its answer: a passage to read ({ t, q, m }) or a chapter's answers to decide
// on ({ people, turns, answers }), as bookden_who_read and bookden_who_decide take them. Times go to the error output.
#include <cstdio>
#include <cstdlib>
#include <exception>
#include <iostream>
#include <string>
#include <thread>

#include "llama.h"
#include "who-core.h"

int main(int argc, char ** argv) {
    if (argc < 2) return 2;
    llama_log_set([](ggml_log_level level, const char * text, void *) { if (level == GGML_LOG_LEVEL_ERROR) fputs(text, stderr); }, nullptr);
    std::string err;
    const int threads = argc > 2 ? atoi(argv[2]) : (int) std::thread::hardware_concurrency();
    BookdenWho * h = nullptr;
    int bad = 0;
    for (std::string line; std::getline(std::cin, line);) {
        if (line.empty()) continue;
        std::string out;
        err.clear();
        try {
            if (line.find("\"people\"") != std::string::npos) out = bookden_who_decide(line, err);
            else {
                if (!h) h = bookden_who_load(argv[1], threads, err);
                BookdenWhoStats st;
                if (h && bookden_who_read(h, line, out, err, &st)) fprintf(stderr, "%d tokens in %.0f ms\n", st.tokens, st.ms);
                else out.clear();
            }
        } catch (const std::exception & e) {
            err = e.what();
            out.clear();
        }
        if (out.empty()) {
            fprintf(stderr, "failed: %s\n", err.c_str());
            out = "null";
            bad++;
        }
        std::cout << out << std::endl;
    }
    bookden_who_free(h);
    return bad ? 1 : 0;
}
