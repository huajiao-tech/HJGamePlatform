# Included after the Creator-generated iOS target. Keep the installed engine intact.
get_filename_component(BILLIARDS_ROOT "${CMAKE_CURRENT_LIST_DIR}/../.." ABSOLUTE)
get_target_property(demo_sources ${CC_EXECUTABLE_NAME} SOURCES)
list(FILTER demo_sources EXCLUDE REGEX "/(ViewController\\.(mm|h)|service/SDKWrapper\\.(m|h))$")
list(FILTER demo_sources EXCLUDE REGEX "/Classes/Game.cpp$")
set_property(TARGET ${CC_EXECUTABLE_NAME} PROPERTY SOURCES "${demo_sources}")
target_sources(${CC_EXECUTABLE_NAME} PRIVATE
    "${BILLIARDS_ROOT}/build/ios-adapter/Game.cpp"
    "${CMAKE_CURRENT_LIST_DIR}/IOSHost.mm"
    "${BILLIARDS_ROOT}/core/src/practice.cpp"
    "${BILLIARDS_ROOT}/core/src/eight_ball.cpp"
    "${BILLIARDS_ROOT}/core/src/match.cpp" "${BILLIARDS_ROOT}/core/src/prediction.cpp")
target_include_directories(${CC_EXECUTABLE_NAME} PRIVATE
    "${CMAKE_CURRENT_LIST_DIR}" "${BILLIARDS_ROOT}/core/include")
set_source_files_properties("${CMAKE_CURRENT_LIST_DIR}/IOSHost.mm"
    "${CC_PROJECT_DIR}/AppDelegate.mm" PROPERTIES COMPILE_FLAGS "-fobjc-arc")
target_compile_options(${CC_EXECUTABLE_NAME} PRIVATE -fno-fast-math -ffp-contract=off)
# Bundled Enoki specializes three std traits for its half type. Xcode 26's
# libc++ diagnoses that legacy extension as an error; limit compatibility to Vec3.
if(CMAKE_CXX_COMPILER_ID STREQUAL "AppleClang" AND CMAKE_CXX_COMPILER_VERSION VERSION_GREATER_EQUAL 17)
    set_property(SOURCE "${COCOS_X_PATH}/cocos/math/Vec3.cpp" APPEND PROPERTY
        COMPILE_OPTIONS -Wno-invalid-specialization)
endif()
target_link_libraries(${CC_EXECUTABLE_NAME} "-framework AVFoundation")
set_target_properties(${CC_EXECUTABLE_NAME} PROPERTIES
    OSX_ARCHITECTURES arm64
    XCODE_ATTRIBUTE_IPHONEOS_DEPLOYMENT_TARGET 15.0
    XCODE_ATTRIBUTE_TARGETED_DEVICE_FAMILY "1,2"
    XCODE_ATTRIBUTE_PRODUCT_BUNDLE_IDENTIFIER "dev.billiards.iosdemo")

# Creator 3.8.8 defaults to x86_64 simulators. Use its shipped Apple Silicon
# simulator libraries, never relabel device binaries or change the editor files.
if(CMAKE_OSX_SYSROOT MATCHES "iphonesimulator")
    set(CMAKE_XCODE_ATTRIBUTE_EXCLUDED_ARCHS[sdk=iphonesimulator*] "")
    set(CMAKE_XCODE_ATTRIBUTE_ARCHS[sdk=iphonesimulator*] "arm64")
    set(CMAKE_XCODE_ATTRIBUTE_VALID_ARCHS[sdk=iphonesimulator*] "arm64")
    get_property(imported_targets DIRECTORY PROPERTY IMPORTED_TARGETS)
    foreach(lib IN LISTS imported_targets)
        # Retired SpiderMonkey placeholders are declared but not shipped or linked.
        if(lib STREQUAL "js_static" OR lib STREQUAL "mozglue")
            continue()
        endif()
        get_target_property(location ${lib} IMPORTED_LOCATION)
        if(location MATCHES "/external/ios/")
            string(REPLACE "/external/ios/" "/external/ios-m1-simulator/" simulator_location "${location}")
            if(NOT EXISTS "${simulator_location}")
                message(FATAL_ERROR "Missing arm64 simulator dependency: ${simulator_location}")
            endif()
            set_target_properties(${lib} PROPERTIES IMPORTED_LOCATION "${simulator_location}")
        endif()
    endforeach()
endif()
