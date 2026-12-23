// Bookden's small on-phone language model (llama.cpp), used to work out who is speaking each line of
// dialogue. Plain C++ so it can be tested on a computer as well as built into the Android app.
#pragma once
#include <atomic>
#include <string>

struct llama_model;
struct llama_context;
struct llama_vocab;

struct BookdenLlm {
    llama_model * model = nullptr;
    llama_context * ctx = nullptr;
    const llama_vocab * vocab = nullptr;
    int n_ctx = 0;
    int n_batch = 512;
    int n_step = 128; // prompt tokens read between two looks at cancel and hold
    std::atomic<bool> cancel{false};
    std::atomic<bool> hold{false}; // wait between steps: something else needs the processor
};

struct BookdenLlmStats {
    int prompt_tokens = 0;
    int gen_tokens = 0;
    double prompt_ms = 0;
    double gen_ms = 0;
};

// Loads a GGUF model. nullptr (and err) on failure.
BookdenLlm * bookden_llm_load(const char * path, int n_ctx, int n_threads, std::string & err);

// Continues a prompt (already in the model's chat format) greedily, constrained by a GBNF grammar when
// one is given, for at most max_tokens. False (and err) on failure or when cancelled.
bool bookden_llm_run(BookdenLlm * h, const std::string & prompt, const std::string & grammar, int max_tokens,
                     std::string & out, std::string & err, BookdenLlmStats * stats);

void bookden_llm_cancel(BookdenLlm * h);
// Forgets an earlier cancel. A run never does that itself, so a cancel just before it starts still counts.
void bookden_llm_arm(BookdenLlm * h);
void bookden_llm_hold(BookdenLlm * h, bool on);
void bookden_llm_threads(BookdenLlm * h, int n);
void bookden_llm_free(BookdenLlm * h);
