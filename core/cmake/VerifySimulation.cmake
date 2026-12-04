# The generated native, Go, TypeScript and package identities must describe this tree.
find_package(Python3 COMPONENTS Interpreter REQUIRED)
get_filename_component(BILLIARDS_ID_ROOT "${CMAKE_CURRENT_LIST_DIR}/../.." ABSOLUTE)
execute_process(COMMAND "${Python3_EXECUTABLE}" "${BILLIARDS_ID_ROOT}/scripts/generate-simulation-id.py" --check
  RESULT_VARIABLE BILLIARDS_ID_STATUS OUTPUT_QUIET ERROR_VARIABLE BILLIARDS_ID_ERROR)
if(NOT BILLIARDS_ID_STATUS EQUAL 0)
  message(FATAL_ERROR "${BILLIARDS_ID_ERROR}")
endif()
