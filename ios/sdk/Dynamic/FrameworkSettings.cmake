# Shared by every SDK Framework target, including future optional modules.
# Xcode generates the bundle metadata; CMake only supplies the target settings.
file(READ "${HJ_ROOT}/VERSION" HJ_SDK_VERSION)
file(READ "${HJ_ROOT}/SDK_DISTRIBUTION_VERSION" HJ_SDK_DISTRIBUTION_VERSION)
string(STRIP "${HJ_SDK_VERSION}" HJ_SDK_VERSION)
string(STRIP "${HJ_SDK_DISTRIBUTION_VERSION}" HJ_SDK_DISTRIBUTION_VERSION)
if(NOT HJ_SDK_VERSION MATCHES "^(0|[1-9][0-9]?[0-9]?)\\.(0|[1-9][0-9]?[0-9]?)\\.(0|[1-9][0-9]?[0-9]?)$")
  message(FATAL_ERROR "Invalid SDK VERSION; expected repository M.F.B")
endif()
string(REPLACE "." "\\." hj_sdk_version_pattern "${HJ_SDK_VERSION}")
if(NOT HJ_SDK_DISTRIBUTION_VERSION MATCHES "^${hj_sdk_version_pattern}-([1-9][0-9]*)$")
  message(FATAL_ERROR "SDK_DISTRIBUTION_VERSION must extend VERSION with a positive candidate")
endif()
set(HJ_SDK_BUNDLE_VERSION "${CMAKE_MATCH_1}")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS
  "${HJ_ROOT}/VERSION" "${HJ_ROOT}/SDK_DISTRIBUTION_VERSION")

function(hj_configure_sdk_framework target)
  set_target_properties(${target} PROPERTIES
    MACOSX_FRAMEWORK_INFO_PLIST "${HJ_ROOT}/ios/sdk/Dynamic/FrameworkInfo.plist.in"
    MACOSX_FRAMEWORK_SHORT_VERSION_STRING "${HJ_SDK_VERSION}"
    MACOSX_FRAMEWORK_BUNDLE_VERSION "${HJ_SDK_BUNDLE_VERSION}"
    INSTALL_NAME_DIR "@rpath"
    BUILD_WITH_INSTALL_NAME_DIR TRUE
    XCODE_ATTRIBUTE_DYLIB_INSTALL_NAME_BASE "@rpath"
    XCODE_ATTRIBUTE_DYLIB_CURRENT_VERSION "1"
    XCODE_ATTRIBUTE_DYLIB_COMPATIBILITY_VERSION "1"
    XCODE_GENERATE_SCHEME TRUE
    XCODE_ATTRIBUTE_GENERATE_INFOPLIST_FILE YES
    XCODE_ATTRIBUTE_MARKETING_VERSION "${HJ_SDK_VERSION}"
    XCODE_ATTRIBUTE_CURRENT_PROJECT_VERSION "${HJ_SDK_BUNDLE_VERSION}"
    XCODE_ATTRIBUTE_VERSIONING_SYSTEM "apple-generic"
    XCODE_ATTRIBUTE_DEVELOPMENT_LANGUAGE en
    XCODE_ATTRIBUTE_DEFINES_MODULE YES
    XCODE_ATTRIBUTE_CLANG_ENABLE_MODULES YES
    XCODE_ATTRIBUTE_FRAMEWORK_SEARCH_PATHS "$(inherited) \"$(BUILT_PRODUCTS_DIR)\" \"$(TARGET_BUILD_DIR)\""
    XCODE_ATTRIBUTE_BUILD_LIBRARY_FOR_DISTRIBUTION YES
    XCODE_ATTRIBUTE_INSTALL_PATH "$(LOCAL_LIBRARY_DIR)/Frameworks"
    XCODE_ATTRIBUTE_SKIP_INSTALL NO
    XCODE_ATTRIBUTE_IPHONEOS_DEPLOYMENT_TARGET 15.0
    XCODE_ATTRIBUTE_GCC_GENERATE_DEBUGGING_SYMBOLS YES
    XCODE_ATTRIBUTE_DEBUG_INFORMATION_FORMAT dwarf-with-dsym)
endfunction()

function(hj_link_sdk_frameworks target)
  # CMake 3.24 otherwise hardcodes Release-iphoneos/Name.framework/Name as a
  # linker input. Archive installs frameworks elsewhere; use Xcode products.
  foreach(dependency IN LISTS ARGN)
    add_dependencies(${target} ${dependency})
    target_link_libraries(${target} PRIVATE "-framework ${dependency}")
  endforeach()
endfunction()

function(hj_add_sdk_resource_bundle target source bundle)
  if(NOT IS_DIRECTORY "${source}")
    message(FATAL_ERROR "Missing ${target} resource input: ${source}")
  endif()
  # Copy to an owned, named resource input. Xcode's Resources phase then puts it
  # in the installed/archived product; a POST_BUILD copy only edits build output.
  set(destination "${CMAKE_CURRENT_BINARY_DIR}/framework-resources/${target}/${bundle}")
  file(GLOB_RECURSE resource_inputs CONFIGURE_DEPENDS "${source}/*")
  set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS ${resource_inputs})
  file(REMOVE_RECURSE "${destination}")
  file(MAKE_DIRECTORY "${destination}")
  file(COPY "${source}/" DESTINATION "${destination}")
  target_sources(${target} PRIVATE "${destination}")
  set_source_files_properties("${destination}" PROPERTIES MACOSX_PACKAGE_LOCATION Resources)
endfunction()

function(hj_add_sdk_distribution_scheme)
  # One dependency graph per platform: archive every SDK framework without
  # recompiling the shared Cocos engine under each module's archive scheme.
  add_custom_target(HJGameSDKDistribution DEPENDS ${ARGN})
  set_target_properties(HJGameSDKDistribution PROPERTIES XCODE_GENERATE_SCHEME TRUE)
endfunction()
