// Makes a smaller copy of a model: who-quant <in.gguf> <out.gguf> <q8_0 | q6_k | q5_k_m | q4_k_m | q4_0>
#include <cstdio>
#include <map>
#include <string>

#include "llama.h"

int main(int argc, char ** argv) {
    static const std::map<std::string, llama_ftype> kinds = {
        {"q8_0", LLAMA_FTYPE_MOSTLY_Q8_0}, {"q6_k", LLAMA_FTYPE_MOSTLY_Q6_K}, {"q5_k_m", LLAMA_FTYPE_MOSTLY_Q5_K_M},
        {"q4_k_m", LLAMA_FTYPE_MOSTLY_Q4_K_M}, {"q4_0", LLAMA_FTYPE_MOSTLY_Q4_0}};
    if (argc < 4 || !kinds.count(argv[3])) {
        fprintf(stderr, "who-quant <in.gguf> <out.gguf> <q8_0 | q6_k | q5_k_m | q4_k_m | q4_0>\n");
        return 2;
    }
    llama_backend_init();
    llama_model_quantize_params p = llama_model_quantize_default_params();
    p.ftype = kinds.at(argv[3]);
    return llama_model_quantize(argv[1], argv[2], &p) ? 1 : 0;
}
