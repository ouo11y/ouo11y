// The native crash: a write through a null pointer (SIGSEGV), two frames deep.
#include <jni.h>

__attribute__((noinline)) static void pour(volatile int *cup) { *cup = 1; }

extern "C" JNIEXPORT void JNICALL Java_com_example_teashop_HomeActivity_overflow(JNIEnv *, jobject) {
  pour(nullptr);
}
