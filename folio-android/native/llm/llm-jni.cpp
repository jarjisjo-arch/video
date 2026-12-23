// The Java side of Bookden's on-phone language model: com.bookden.llm.LocalLlm.
#include <jni.h>
#include <android/log.h>

#include <exception>
#include <string>

#include "llama.h"
#include "llm-core.h"

static std::string bytes(JNIEnv * env, jbyteArray a) {
    if (!a) return {};
    jsize n = env->GetArrayLength(a);
    std::string s((size_t) n, '\0');
    if (n > 0) env->GetByteArrayRegion(a, 0, n, reinterpret_cast<jbyte *>(&s[0]));
    return s;
}

static void fail(JNIEnv * env, const std::string & why) {
    jclass c = env->FindClass("java/lang/IllegalStateException");
    if (c) env->ThrowNew(c, why.c_str());
}

// warnings and errors only (the rest of a line, GGML_LOG_LEVEL_CONT, is mostly the dots of a progress bar)
static void log_to_android(enum ggml_log_level level, const char * text, void *) {
    if (level == GGML_LOG_LEVEL_WARN || level == GGML_LOG_LEVEL_ERROR) __android_log_print(level == GGML_LOG_LEVEL_ERROR ? ANDROID_LOG_ERROR : ANDROID_LOG_WARN, "BookdenLlm", "%s", text);
}

extern "C" JNIEXPORT jlong JNICALL Java_com_bookden_llm_LocalLlm_nativeLoad(JNIEnv * env, jclass, jbyteArray path, jint n_ctx, jint n_threads) {
    llama_log_set(log_to_android, nullptr);
    std::string err;
    std::string p = bytes(env, path);
    BookdenLlm * h = nullptr;
    try {
        h = bookden_llm_load(p.c_str(), n_ctx, n_threads, err);
    } catch (const std::exception & e) {
        err = e.what();
    } catch (...) {
        err = "couldn't load the model";
    }
    if (!h) {
        fail(env, err);
        return 0;
    }
    return reinterpret_cast<jlong>(h);
}

extern "C" JNIEXPORT jbyteArray JNICALL Java_com_bookden_llm_LocalLlm_nativeRun(JNIEnv * env, jclass, jlong handle, jbyteArray prompt, jbyteArray grammar, jint max_tokens, jlongArray stats) {
    auto * h = reinterpret_cast<BookdenLlm *>(handle);
    if (!h) {
        fail(env, "not loaded");
        return nullptr;
    }
    std::string out, err;
    BookdenLlmStats st;
    bool ok = false;
    try {
        ok = bookden_llm_run(h, bytes(env, prompt), bytes(env, grammar), max_tokens, out, err, &st);
    } catch (const std::exception & e) {
        err = e.what();
    } catch (...) {
        err = "the model stopped";
    }
    if (!ok) {
        fail(env, err);
        return nullptr;
    }
    if (stats && env->GetArrayLength(stats) >= 4) {
        jlong v[4] = {st.prompt_tokens, st.gen_tokens, (jlong) st.prompt_ms, (jlong) st.gen_ms};
        env->SetLongArrayRegion(stats, 0, 4, v);
    }
    jbyteArray r = env->NewByteArray((jsize) out.size());
    if (r && !out.empty()) env->SetByteArrayRegion(r, 0, (jsize) out.size(), reinterpret_cast<const jbyte *>(out.data()));
    return r;
}

extern "C" JNIEXPORT void JNICALL Java_com_bookden_llm_LocalLlm_nativeCancel(JNIEnv *, jclass, jlong handle) {
    bookden_llm_cancel(reinterpret_cast<BookdenLlm *>(handle));
}

extern "C" JNIEXPORT void JNICALL Java_com_bookden_llm_LocalLlm_nativeArm(JNIEnv *, jclass, jlong handle) {
    bookden_llm_arm(reinterpret_cast<BookdenLlm *>(handle));
}

extern "C" JNIEXPORT void JNICALL Java_com_bookden_llm_LocalLlm_nativeHold(JNIEnv *, jclass, jlong handle, jboolean on) {
    bookden_llm_hold(reinterpret_cast<BookdenLlm *>(handle), on == JNI_TRUE);
}

extern "C" JNIEXPORT void JNICALL Java_com_bookden_llm_LocalLlm_nativeThreads(JNIEnv *, jclass, jlong handle, jint n) {
    bookden_llm_threads(reinterpret_cast<BookdenLlm *>(handle), n);
}

extern "C" JNIEXPORT void JNICALL Java_com_bookden_llm_LocalLlm_nativeFree(JNIEnv *, jclass, jlong handle) {
    bookden_llm_free(reinterpret_cast<BookdenLlm *>(handle));
}
