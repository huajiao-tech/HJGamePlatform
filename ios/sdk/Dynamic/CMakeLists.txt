cmake_minimum_required(VERSION 3.24)
set(CMAKE_SYSTEM_NAME iOS)
project(HJGameSDK LANGUAGES C CXX OBJC OBJCXX ASM Swift)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_OSX_ARCHITECTURES arm64)
set(CMAKE_OSX_DEPLOYMENT_TARGET 15.0)
get_filename_component(HJ_ROOT "${CMAKE_CURRENT_LIST_DIR}/../../.." ABSOLUTE)
include("${CMAKE_CURRENT_LIST_DIR}/FrameworkSettings.cmake")
include("${HJ_ROOT}/core/cmake/VerifySimulation.cmake")
find_package(Threads REQUIRED)
if(NOT HJ_PROJECT OR NOT EXISTS "${HJ_PROJECT}/hjgame-source.json" OR NOT HJ_GENERATED OR NOT EXISTS "${HJ_GENERATED}/provenance.json")
  message(FATAL_ERROR "Pass matching HJ_PROJECT and HJ_GENERATED from the iOS dynamic export/generator")
endif()
set(RES_DIR "${HJ_GENERATED}/resources")
set(CC_PROJECT_DIR "${HJ_GENERATED}")
include("${HJ_PROJECT}/native/engine/common/CMakeLists.txt")
# Apple's WebSocket client uses SocketRocket, CFStream and Security. Creator
# also adds the libwebsockets OpenSSL imports for USE_SOCKET; they are unused
# here and its arm64 simulator archives actually contain device objects.
if(USE_WEBSOCKET_SERVER)
  message(FATAL_ERROR "The iOS SDK supports the Apple WebSocket client only")
endif()
foreach(property LINK_LIBRARIES INTERFACE_LINK_LIBRARIES)
  get_target_property(engine_links cocos_engine ${property})
  list(FILTER engine_links EXCLUDE REGEX "^(ssl|crypto)$")
  set_property(TARGET cocos_engine PROPERTY ${property} "${engine_links}")
endforeach()
foreach(property LINK_OPTIONS INTERFACE_LINK_OPTIONS)
  get_target_property(engine_options cocos_engine ${property})
  if(engine_options)
    list(FILTER engine_options EXCLUDE REGEX "^-Wl,-ld_classic$")
    set_property(TARGET cocos_engine PROPERTY ${property} "${engine_options}")
  endif()
endforeach()
get_property(imported DIRECTORY PROPERTY IMPORTED_TARGETS)
set(webp_reindexed FALSE)
set(tbb_rebuilt FALSE)
foreach(lib IN LISTS imported)
  # The generated Creator project declares device imports for both SDKs.
  if(lib STREQUAL "js_static" OR lib STREQUAL "mozglue")
    continue()
  endif()
  get_target_property(location ${lib} IMPORTED_LOCATION)
  if(CMAKE_OSX_SYSROOT MATCHES "iphonesimulator" AND location MATCHES "/external/ios/libs/libtbb_static.a$")
    set(rebuilt_tbb "${HJ_GENERATED}/libtbb-simulator-arm64-ios15.a")
    if(NOT EXISTS "${rebuilt_tbb}")
      message(FATAL_ERROR "Run prepare-ios-dynamic.py with the pinned TBB source first")
    endif()
    set_target_properties(${lib} PROPERTIES IMPORTED_LOCATION "${rebuilt_tbb}")
    set(tbb_rebuilt TRUE)
    continue()
  endif()
  if(CMAKE_OSX_SYSROOT MATCHES "iphonesimulator" AND location MATCHES "/external/ios/")
    string(REPLACE "/external/ios/" "/external/ios-m1-simulator/" simulator_location "${location}")
    if(NOT EXISTS "${simulator_location}")
      message(FATAL_ERROR "Missing arm64 simulator dependency: ${simulator_location}")
    endif()
    set_target_properties(${lib} PROPERTIES IMPORTED_LOCATION "${simulator_location}")
  endif()
  if(location MATCHES "/external/ios/libs/libwebp.a$")
    if(CMAKE_OSX_SYSROOT MATCHES "iphonesimulator")
      set(aligned_webp "${HJ_GENERATED}/libwebp-simulator-arm64-aligned.a")
    else()
      set(aligned_webp "${HJ_GENERATED}/libwebp-arm64-aligned.a")
    endif()
    if(NOT EXISTS "${aligned_webp}")
      message(FATAL_ERROR "Run prepare-ios-dynamic.py for both platforms first")
    endif()
    set_target_properties(${lib} PROPERTIES IMPORTED_LOCATION "${aligned_webp}")
    set(webp_reindexed TRUE)
  endif()
endforeach()
if(NOT webp_reindexed)
  message(FATAL_ERROR "Pinned Creator WebP target was not found")
endif()
if(CMAKE_OSX_SYSROOT MATCHES "iphonesimulator")
  if(NOT tbb_rebuilt)
    message(FATAL_ERROR "Pinned Creator TBB target was not found")
  endif()
  set(CMAKE_XCODE_ATTRIBUTE_EXCLUDED_ARCHS[sdk=iphonesimulator*] "")
  set(CMAKE_XCODE_ATTRIBUTE_ARCHS[sdk=iphonesimulator*] "arm64")
  set(CMAKE_XCODE_ATTRIBUTE_VALID_ARCHS[sdk=iphonesimulator*] "arm64")
endif()
get_target_property(engine_sources cocos_engine SOURCES)
foreach(name IOSPlatform.mm SystemWindow.mm Screen.mm System.mm Root.cpp WebSocket-apple.mm AudioEngine.cpp AudioEngine-inl.mm)
  list(FILTER engine_sources EXCLUDE REGEX "/${name}$")
  list(APPEND engine_sources "${HJ_GENERATED}/${name}")
endforeach()
list(FILTER engine_sources EXCLUDE REGEX "/ios/AppDelegateBridge.mm$")
set_property(TARGET cocos_engine PROPERTY SOURCES "${engine_sources}")
if(NOT USE_AUDIO)
  message(FATAL_ERROR "Core requires Cocos audio")
endif()
if(NOT USE_SOCKET)
  message(FATAL_ERROR "Core requires Cocos WebSocket; regenerate the iOS Runtime configuration")
endif()
set_source_files_properties("${HJ_GENERATED}/WebSocket-apple.mm" PROPERTIES COMPILE_FLAGS "-fobjc-arc")
set_source_files_properties("${HJ_GENERATED}/AudioEngine-inl.mm" PROPERTIES COMPILE_FLAGS "-fno-objc-arc")
target_compile_options(cocos_engine PRIVATE "$<$<COMPILE_LANGUAGE:C,CXX,OBJC,OBJCXX>:-include${HJ_GENERATED}/SocketRocketPrefix.h>")
target_compile_definitions(cocos_engine PUBLIC View=HJGameMetalView MyTimer=HJGameUnusedTimer
  AudioEngineSessionHandler=HJGameAudioEngineSessionHandler CCMotionDispatcher=HJGameMotionDispatcher CanvasRenderingContext2DDelegateImpl=HJGameCanvasDelegate
  DownloadTaskWrapper=HJGameDownloadTask DownloaderAppleImpl=HJGameDownloader
  HttpAsynConnection=HJGameHTTPConnection JsbBridge=HJGameJSBridge)
target_include_directories(cocos_engine PRIVATE "${HJ_ROOT}/android/cocos-core/src/main/cpp" "${COCOS_X_PATH}/cocos/platform/ios" "${COCOS_X_PATH}/cocos/platform/ios/modules" "${COCOS_X_PATH}/cocos/audio/apple")
set_source_files_properties("${COCOS_X_PATH}/cocos/math/Vec3.cpp" PROPERTIES COMPILE_OPTIONS "-Wno-invalid-specialization")

# CMake's Cocos usage macros are C/C++ only, not valid Swift -D flags.
get_target_property(engine_definitions cocos_engine COMPILE_DEFINITIONS)
set_property(TARGET cocos_engine PROPERTY INTERFACE_COMPILE_DEFINITIONS "")
file(GLOB swift_sources CONFIGURE_DEPENDS "${HJ_ROOT}/ios/sdk/Core/Sources/HJGameCore/*.swift")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${HJ_ROOT}/content/internal/catalogidentity/catalog-signing.json" "${HJ_ROOT}/scripts/catalog_signing.py")
set(catalog_trust_source "${CMAKE_CURRENT_BINARY_DIR}/EmbeddedCatalogTrust.generated.swift")
execute_process(COMMAND python3 "${HJ_ROOT}/scripts/catalog_signing.py" --swift-output "${catalog_trust_source}" RESULT_VARIABLE catalog_trust_status)
if(NOT catalog_trust_status EQUAL 0)
  message(FATAL_ERROR "Invalid fixed catalog signing configuration")
endif()
set(HJ_SDK_VARIANT "debug" CACHE STRING "SDK artifact variant")
set(sdk_build_source "${CMAKE_CURRENT_BINARY_DIR}/EmbeddedSDKBuildInfo.generated.swift")
execute_process(COMMAND python3 "${HJ_ROOT}/scripts/generate-ios-sdk-build-info.py" --variant "${HJ_SDK_VARIANT}" --output "${sdk_build_source}" RESULT_VARIABLE sdk_build_status)
if(NOT sdk_build_status EQUAL 0)
  message(FATAL_ERROR "Cannot generate immutable SDK release identity")
endif()
list(APPEND swift_sources "${catalog_trust_source}" "${sdk_build_source}")
add_library(HJGameCore SHARED ${swift_sources}
  "${HJ_ROOT}/ios/sdk/Core/Native/HJGameNativeRuntime.mm"
  "${HJ_ROOT}/ios/sdk/Core/Native/HJGameCore.h"
  "${HJ_ROOT}/android/cocos-core/src/main/cpp/CoreGame.cpp"
  "${HJ_GENERATED}/CoreBridge.cpp")
target_compile_definitions(HJGameCore PRIVATE "$<$<COMPILE_LANGUAGE:C,CXX,OBJC,OBJCXX>:${engine_definitions}>")
target_compile_options(HJGameCore PRIVATE "$<$<COMPILE_LANGUAGE:OBJC,OBJCXX>:-fobjc-arc>")
set_source_files_properties("${HJ_ROOT}/ios/sdk/Core/Native/HJGameNativeRuntime.mm" PROPERTIES
  COMPILE_FLAGS "-fobjc-arc -DView=HJGameMetalView")
target_include_directories(HJGameCore PRIVATE "${HJ_ROOT}/android/cocos-core/src/main/cpp" "${HJ_PROJECT}/native/engine/common/Classes")
target_link_libraries(HJGameCore PRIVATE cocos_engine "-framework UIKit" "-framework Foundation" "-framework CryptoKit" "-framework Metal" "-framework QuartzCore")
set_target_properties(HJGameCore PROPERTIES
  FRAMEWORK TRUE MACOSX_FRAMEWORK_IDENTIFIER dev.gameplatform.core
  PUBLIC_HEADER "${HJ_ROOT}/ios/sdk/Core/Native/HJGameCore.h"
  XCODE_ATTRIBUTE_PRODUCT_BUNDLE_IDENTIFIER dev.gameplatform.core
  XCODE_ATTRIBUTE_SWIFT_VERSION "5.0" XCODE_ATTRIBUTE_SWIFT_INSTALL_OBJC_HEADER YES
  XCODE_ATTRIBUTE_SWIFT_OBJC_INTERFACE_HEADER_NAME "HJGameCore-Swift.h"
  XCODE_ATTRIBUTE_DEFINES_MODULE YES XCODE_ATTRIBUTE_CLANG_ENABLE_MODULES YES
  XCODE_ATTRIBUTE_IPHONEOS_DEPLOYMENT_TARGET 15.0
  XCODE_ATTRIBUTE_BUILD_LIBRARY_FOR_DISTRIBUTION YES
  XCODE_ATTRIBUTE_DEBUG_INFORMATION_FORMAT dwarf-with-dsym)
# Do not transitively relink another engine into game capability modules.
set_property(TARGET HJGameCore PROPERTY INTERFACE_LINK_LIBRARIES "")
hj_add_sdk_resource_bundle(HJGameCore "${HJ_GENERATED}/resources/data" HJGameLauncher.bundle)

add_library(HJBilliardsCapability SHARED
  "${HJ_ROOT}/ios/sdk/Billiards/HJBilliardsCapability.h"
  "${HJ_ROOT}/ios/sdk/Billiards/HJBilliardsCapability.mm"
  "${HJ_GENERATED}/BilliardsPractice.cpp"
  "${HJ_ROOT}/core/src/practice.cpp" "${HJ_ROOT}/core/src/pose_physics.cpp" "${HJ_ROOT}/core/src/eight_ball.cpp" "${HJ_ROOT}/core/src/match.cpp"
  "${HJ_ROOT}/core/src/prediction.cpp")
target_include_directories(HJBilliardsCapability PRIVATE "${HJ_ROOT}/core/include"
  "${HJ_ROOT}/android/cocos-core/src/main/cpp" "${HJ_GENERATED}" $<TARGET_PROPERTY:cocos_engine,INCLUDE_DIRECTORIES>)
target_compile_definitions(HJBilliardsCapability PRIVATE ${engine_definitions})
target_compile_options(HJBilliardsCapability PRIVATE -fno-fast-math -ffp-contract=off)
set_source_files_properties("${HJ_ROOT}/ios/sdk/Billiards/HJBilliardsCapability.mm" PROPERTIES COMPILE_FLAGS "-fobjc-arc")
target_link_libraries(HJBilliardsCapability PRIVATE Threads::Threads "-framework AVFoundation" "-framework Foundation")
hj_link_sdk_frameworks(HJBilliardsCapability HJGameCore)
set_target_properties(HJBilliardsCapability PROPERTIES FRAMEWORK TRUE
  MACOSX_FRAMEWORK_IDENTIFIER dev.gameplatform.billiards
  PUBLIC_HEADER "${HJ_ROOT}/ios/sdk/Billiards/HJBilliardsCapability.h" XCODE_ATTRIBUTE_PRODUCT_BUNDLE_IDENTIFIER dev.gameplatform.billiards
  XCODE_ATTRIBUTE_DEFINES_MODULE YES XCODE_ATTRIBUTE_CLANG_ENABLE_MODULES YES XCODE_ATTRIBUTE_IPHONEOS_DEPLOYMENT_TARGET 15.0
  XCODE_ATTRIBUTE_DEBUG_INFORMATION_FORMAT dwarf-with-dsym)

set(HJ_ENGINE_BUILD_ID "unconfigured-runtime" CACHE STRING "Exact same-source Runtime identity")
add_library(HJGomokuCapability SHARED
  "${HJ_ROOT}/ios/sdk/Gomoku/HJGomokuCapability.h"
  "${HJ_ROOT}/ios/sdk/Gomoku/HJGomokuCapability.mm")
target_include_directories(HJGomokuCapability PRIVATE "${HJ_ROOT}/android/cocos-core/src/main/cpp" $<TARGET_PROPERTY:cocos_engine,INCLUDE_DIRECTORIES>)
target_compile_definitions(HJGomokuCapability PRIVATE ${engine_definitions})
target_compile_options(HJGomokuCapability PRIVATE -fobjc-arc)
target_link_libraries(HJGomokuCapability PRIVATE "-framework AVFoundation" "-framework Foundation")
hj_link_sdk_frameworks(HJGomokuCapability HJGameCore)
set_target_properties(HJGomokuCapability PROPERTIES FRAMEWORK TRUE
  MACOSX_FRAMEWORK_IDENTIFIER dev.gameplatform.gomoku
  PUBLIC_HEADER "${HJ_ROOT}/ios/sdk/Gomoku/HJGomokuCapability.h"
  XCODE_ATTRIBUTE_PRODUCT_BUNDLE_IDENTIFIER dev.gameplatform.gomoku
  XCODE_ATTRIBUTE_DEFINES_MODULE YES XCODE_ATTRIBUTE_CLANG_ENABLE_MODULES YES
  XCODE_ATTRIBUTE_IPHONEOS_DEPLOYMENT_TARGET 15.0
  XCODE_ATTRIBUTE_DEBUG_INFORMATION_FORMAT dwarf-with-dsym)
if(DEFINED HJ_DEBUG_KEY_ID OR DEFINED HJ_DEBUG_KEY_BASE64)
  message(FATAL_ERROR "Catalog trust is fixed in content/internal/catalogidentity/catalog-signing.json; build overrides are forbidden")
endif()
if(NOT HJ_ENGINE_BUILD_ID MATCHES "^[A-Za-z0-9._-]+$")
  message(FATAL_ERROR "Invalid fixed Runtime identity")
endif()
# Vendor-independent V2 coordination layer. Reuses Core's only Native engine.
add_library(GamePlatformV2 SHARED "${HJ_ROOT}/ios/sdk/Platform/GamePlatformV2.mm" "${HJ_ROOT}/ios/sdk/Platform/GamePlatformV2.h")
target_compile_options(GamePlatformV2 PRIVATE -fobjc-arc)
target_link_libraries(GamePlatformV2 PRIVATE "-framework UIKit" "-framework Foundation" "-framework CoreGraphics")
hj_link_sdk_frameworks(GamePlatformV2 HJGameCore)
set_target_properties(GamePlatformV2 PROPERTIES FRAMEWORK TRUE
  PUBLIC_HEADER "${HJ_ROOT}/ios/sdk/Platform/GamePlatformV2.h"
  MACOSX_FRAMEWORK_IDENTIFIER dev.gameplatform.platform
  XCODE_ATTRIBUTE_PRODUCT_BUNDLE_IDENTIFIER dev.gameplatform.platform
  XCODE_ATTRIBUTE_DEFINES_MODULE YES XCODE_ATTRIBUTE_CLANG_ENABLE_MODULES YES
  XCODE_ATTRIBUTE_IPHONEOS_DEPLOYMENT_TARGET 15.0 XCODE_ATTRIBUTE_DEBUG_INFORMATION_FORMAT dwarf-with-dsym)

get_property(hj_sdk_targets DIRECTORY PROPERTY BUILDSYSTEM_TARGETS)
foreach(module IN LISTS hj_sdk_targets)
  get_target_property(hj_is_framework ${module} FRAMEWORK)
  if(hj_is_framework)
    hj_configure_sdk_framework(${module})
    # ld can emit a 15.0 dylib even after loading static objects built for 15.4.
    # Treat dependency platform/deployment warnings as failures, not just labels.
    target_link_options(${module} PRIVATE "LINKER:-fatal_warnings")
    set(privacy "${HJ_ROOT}/ios/sdk/Privacy/${module}/PrivacyInfo.xcprivacy")
    target_sources(${module} PRIVATE "${privacy}")
    set_source_files_properties("${privacy}" PROPERTIES MACOSX_PACKAGE_LOCATION Resources)
  endif()
endforeach()

set(hj_distribution_targets HJGameCore HJBilliardsCapability HJGomokuCapability GamePlatformV2)
hj_add_sdk_distribution_scheme(${hj_distribution_targets})

add_executable(BilliardsSDKHost MACOSX_BUNDLE "${HJ_ROOT}/ios/sdk/Host/main.mm" "${HJ_ROOT}/ios/sdk/Host/PlatformV2Tests.mm")
target_include_directories(BilliardsSDKHost PRIVATE "${HJ_ROOT}/ios/sdk/Platform" "${HJ_ROOT}/ios/sdk/Host")
target_compile_options(BilliardsSDKHost PRIVATE -fobjc-arc)
target_link_libraries(BilliardsSDKHost PRIVATE HJGameCore HJBilliardsCapability HJGomokuCapability GamePlatformV2 "-framework UIKit" "-framework AVFoundation")
set_target_properties(BilliardsSDKHost PROPERTIES
  MACOSX_BUNDLE_INFO_PLIST "${HJ_ROOT}/ios/sdk/Host/Info.plist"
  XCODE_ATTRIBUTE_PRODUCT_BUNDLE_IDENTIFIER dev.billiards.sdkhost
  XCODE_ATTRIBUTE_IPHONEOS_DEPLOYMENT_TARGET 15.0
  XCODE_ATTRIBUTE_LD_RUNPATH_SEARCH_PATHS "@executable_path/Frameworks"
  XCODE_EMBED_FRAMEWORKS "HJGameCore;HJBilliardsCapability;HJGomokuCapability;GamePlatformV2"
  XCODE_EMBED_FRAMEWORKS_CODE_SIGN_ON_COPY YES)
