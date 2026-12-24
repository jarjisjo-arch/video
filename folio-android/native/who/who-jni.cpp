// The Java side of the AI that works out who speaks: com.bookden.who.WhoSpeaks.
#include <jni.h>
#include <android/log.h>

#include <exception>
#include <string>

#include "llama.h"
#include "who-core.h"

static std::string bytes(JNIEnv * env, jbyteArray a) {
    if (!a) return {};
    jsize n = env->GetArrayLength(a);
    std::string s((size_t) n, '\0');
    if (n > 0) env->GetByteArrayRegion(a, 0, n, reinterpret_cast<jbyte *>(&s[0]));
    return s;
}

static jbyteArray bytes(JNIEnv * env, const std::string & s) {
    jbyteArray r = env->NewByteArray((jsize) s.size());
    if (r && !s.empty()) env->SetByteArrayRegion(r, 0, (jsize) s.size(), reinterpret_cast<const jbyte *>(s.data()));
    return r;
}

static void fail(JNIEnv * env, const std::string & why) {
    jclass c = env->FindClass("java/lang/IllegalStateException");
    if (c) env->ThrowNew(c, why.c_str());
}

// warnings and errors only (the rest of a line, GGML_LOG_LEVEL_CONT, is mostly the dots of a progress bar)
static void log_to_android(enum ggml_log_level level, const char * text, void *) {
    if (level == GGML_LOG_LEVEL_WARN || level == GGML_LOG_LEVEL_ERROR) __android_log_print(level == GGML_LOG_LEVEL_ERROR ? ANDROID_LOG_ERROR : ANDROID_LOG_WARN, "BookdenWho", "%s", text);
}

extern "C" JNIEXPORT jlong JNICALL Java_com_bookden_who_WhoSpeaks_nativeLoad(JNIEnv * env, jclass, jbyteArray path, jint n_threads) {
    llama_log_set(log_to_android, nullptr);
    std::string err;
    BookdenWho * h = nullptr;
    try {
        h = bookden_who_load(bytes(env, path).c_str(), n_threads, err);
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

extern "C" JNIEXPORT jbyteArray JNICALL Java_com_bookden_who_WhoSpeaks_nativeRead(JNIEnv * env, jclass, jlong handle, jbyteArray request, jlongArray stats) {
    auto * h = reinterpret_cast<BookdenWho *>(handle);
    if (!h) {
        fail(env, "not loaded");
        return nullptr;
    }
    std::string out, err;
    BookdenWhoStats st;
    if (!bookden_who_read(h, bytes(env, request), out, err, &st)) {
        fail(env, err);
        return nullptr;
    }
    if (stats && env->GetArrayLength(stats) >= 2) {
        jlong v[2] = {st.tokens, (jlong) st.ms};
        env->SetLongArrayRegion(stats, 0, 2, v);
    }
    return bytes(env, out);
}

extern "C" JNIEXPORT jbyteArray JNICALL Java_com_bookden_who_WhoSpeaks_nativeDecide(JNIEnv * env, jclass, jbyteArray request) {
    std::string out, err;
    try {
        out = bookden_who_decide(bytes(env, request), err);
    } catch (const std::exception & e) {
        err = e.what();
        out.clear();
    }
    if (out.empty()) {
        fail(env, err);
        return nullptr;
    }
    return bytes(env, out);
}

extern "C" JNIEXPORT void JNICALL Java_com_bookden_who_WhoSpeaks_nativeCancel(JNIEnv *, jclass, jlong handle) {
    bookden_who_cancel(reinterpret_cast<BookdenWho *>(handle));
}

extern "C" JNIEXPORT void JNICALL Java_com_bookden_who_WhoSpeaks_nativeArm(JNIEnv *, jclass, jlong handle) {
    bookden_who_arm(reinterpret_cast<BookdenWho *>(handle));
}

extern "C" JNIEXPORT void JNICALL Java_com_bookden_who_WhoSpeaks_nativeThreads(JNIEnv *, jclass, jlong handle, jint n) {
    bookden_who_threads(reinterpret_cast<BookdenWho *>(handle), n);
}

extern "C" JNIEXPORT void JNICALL Java_com_bookden_who_WhoSpeaks_nativeFree(JNIEnv *, jclass, jlong handle) {
    bookden_who_free(reinterpret_cast<BookdenWho *>(handle));
}
