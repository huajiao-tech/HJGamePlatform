#pragma once

#include "HarmonyRenderCoordinator.h"

// Included after the pinned GLES3Std/GPUObjects declarations. These checks are
// part of the lifecycle transaction, independently of Cocos CC_DEBUG macros.
// Only the approved in-flight background Window swap has an error exception.
// Foreground/other EGL errors retain the original debug fatal path.
namespace hjgame {

class EglTransactions final {
public:
    static bool windowPresentResult(bool accepted, EGLint error, const void* swapchain) {
        if (!accepted && error == EGL_BAD_ALLOC && RenderCoordinator::isBackgroundWindowFrame(swapchain)) {
            CC_LOG_INFO("GP2_NATIVE_BACKGROUND_PRESENT_DISCARDED error=0x%x", error);
            return false;
        }
#if CC_DEBUG > 0
        if (error != EGL_SUCCESS) {
            CC_LOG_ERROR("eglSwapBuffers returned EGL error: 0x%x", error);
            CC_ABORT();
        }
#endif
        if (!accepted || error != EGL_SUCCESS) {
            RenderCoordinator::transactionFailed("window_present", "egl_swap_failed");
            return false;
        }
        return true;
    }

    static bool eglResult(bool accepted, const char* stage, const char* reason) {
        const auto error = eglGetError();
        if (!accepted || error != EGL_SUCCESS) {
            RenderCoordinator::transactionFailed(stage, reason);
            return false;
        }
        return true;
    }

    static bool current(EGLDisplay display, EGLContext context, EGLSurface draw, EGLSurface read, const char* stage) {
        const bool matches = eglGetCurrentDisplay() == display && eglGetCurrentContext() == context &&
            eglGetCurrentSurface(EGL_DRAW) == draw && eglGetCurrentSurface(EGL_READ) == read;
        return eglResult(matches, stage, "current_target_mismatch");
    }

    static bool bound(bool accepted, EGLDisplay display, EGLContext context, EGLSurface surface, const char* stage) {
        if (display == EGL_NO_DISPLAY || context == EGL_NO_CONTEXT || surface == EGL_NO_SURFACE) {
            RenderCoordinator::transactionFailed(stage, "egl_target_missing");
            return false;
        }
        return eglResult(accepted, stage, "egl_make_current_failed") && current(display, context, surface, surface, stage);
    }

    static bool glResult(const char* operation) {
        const auto error = glGetError();
        if (error != GL_NO_ERROR) {
            GraphicsObserver::glError(error, operation, __LINE__);
            RenderCoordinator::graphicsError(error);
            return false;
        }
        return true;
    }

    static bool finish(EGLDisplay display, EGLContext context, EGLSurface surface, const char* stage) {
        if (!current(display, context, surface, surface, stage)) return false;
        GL_CHECK(glFinish());
        return glResult("glFinish") && current(display, context, surface, surface, stage);
    }

    static bool querySize(EGLDisplay display, EGLSurface surface, EGLint& width, EGLint& height) {
        EGLBoolean accepted = EGL_FALSE;
        EGL_CHECK(accepted = eglQuerySurface(display, surface, EGL_WIDTH, &width));
        if (!eglResult(accepted == EGL_TRUE, "target_geometry", "egl_surface_query_failed")) return false;
        EGL_CHECK(accepted = eglQuerySurface(display, surface, EGL_HEIGHT, &height));
        if (!eglResult(accepted == EGL_TRUE, "target_geometry", "egl_surface_query_failed")) return false;
        if (width < 1 || height < 1) {
            RenderCoordinator::transactionFailed("target_geometry", "egl_surface_size_invalid");
            return false;
        }
        return true;
    }

    static bool destroySurface(EGLDisplay display, EGLSurface surface, const char* stage) {
        EGLBoolean accepted = EGL_FALSE;
        EGL_CHECK(accepted = eglDestroySurface(display, surface));
        return eglResult(accepted == EGL_TRUE, stage, "egl_surface_destroy_failed");
    }

    static bool destroyContext(EGLDisplay display, EGLContext context) {
        EGLBoolean accepted = EGL_FALSE;
        EGL_CHECK(accepted = eglDestroyContext(display, context));
        return eglResult(accepted == EGL_TRUE, "device_retire", "egl_context_destroy_failed");
    }
};

} // namespace hjgame
