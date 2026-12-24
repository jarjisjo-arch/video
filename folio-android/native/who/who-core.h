// The AI that works out who says each line of a story (ModernBookNLP's model, run by llama.cpp). It reads a passage of
// up to about 2,000 words at once and scores, for every piece of speech, every place where somebody is named; decide()
// turns the scores of a whole chapter into a speaker for each piece. folio/js/reader/who.js writes the requests.
// Plain C++, so it can be tested on a computer as well as built into the Android app.
#pragma once
#include <atomic>
#include <string>
#include <vector>

struct llama_model;
struct llama_context;
struct llama_vocab;

struct BookdenWho {
    llama_model * model = nullptr;
    llama_context * ctx = nullptr;
    const llama_vocab * vocab = nullptr;
    int n_embd = 0;
    int n_ctx = 0; // tokens there is room for (it grows when a passage needs more)
    int n_threads = 2;
    // the last layers, which llama.cpp doesn't know: score = w2 . gelu(wq [first; last of the speech] + wm [first; last of the name] + b) + b2
    std::vector<float> wq, wm, b, w2;
    float b2 = 0;
    std::atomic<bool> cancel{false};
};

struct BookdenWhoStats {
    int tokens = 0;
    double ms = 0; // of work: without the time it stood still for the voice, or because the phone had put the app to sleep
};

// Loads the model: a GGUF file with the last layers behind it (folio-android/voices/who/pack.py). nullptr (and err) on failure.
BookdenWho * bookden_who_load(const char * path, int n_threads, std::string & err);

// Reads one passage. request: { t: text, q: [[first word, end, piece]], m: [[first word, end, person | -1 he | -2 she]] },
// the words of t with a space after each and "\n\n" before each paragraph but the first. answer: { q: [piece], s: [[[person,
// score], ... best first]], g: [how much more "he" than "she"] }, a list for each piece. False (and err) on failure or when cancelled.
// It works at the lowest priority: the voice, and whatever the phone is used for, come first.
bool bookden_who_read(BookdenWho * h, const std::string & request, std::string & answer, std::string & err, BookdenWhoStats * stats);

// Who says each piece. request: { people: [{ g: "m" | "f" | "", r: 1 "the girl", 2 "his mother" }], turns: [the speech each
// piece is part of], answers: [what bookden_who_read gave, for each passage] }. Returns { who: [person or -1], p: [how sure, 0
// to 1], g: ["m" | "f" | "" for each person] }; an empty string (and err) on failure. Needs no model.
std::string bookden_who_decide(const std::string & request, std::string & err);

void bookden_who_cancel(BookdenWho * h);
// Forgets an earlier cancel. Reading never does that itself, so a cancel just before it starts still counts.
void bookden_who_arm(BookdenWho * h);
void bookden_who_threads(BookdenWho * h, int n);
void bookden_who_free(BookdenWho * h);
