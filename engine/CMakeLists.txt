cmake_minimum_required(VERSION 3.22)

# The engine runs on the three team Macs (all Apple silicon). Build for an older macOS so the
# binary committed in engine/dist/ starts on all of them.
set(CMAKE_OSX_DEPLOYMENT_TARGET "12.0" CACHE STRING "")
set(CMAKE_OSX_ARCHITECTURES "arm64" CACHE STRING "")

project(Engine VERSION 0.1.0 LANGUAGES C CXX)

include(FetchContent)
# JUCE 8.0.17
FetchContent_Declare(JUCE
    URL https://codeload.github.com/juce-framework/JUCE/tar.gz/e548e97a54a083acbfc330d584419fd074409045
    URL_HASH SHA256=313d076c2398157555077215fc875b59c3dde5be61606a6882816027246fbcb3)
FetchContent_MakeAvailable(JUCE)

juce_add_gui_app(Engine
    PRODUCT_NAME "Engine"
    BUNDLE_ID org.codexhackathon.engine
    NEEDS_WEB_BROWSER FALSE
    NEEDS_CURL FALSE)

target_sources(Engine PRIVATE Main.cpp)
target_compile_features(Engine PRIVATE cxx_std_20)
target_compile_definitions(Engine PRIVATE
    JUCE_PLUGINHOST_VST3=1
    JUCE_PLUGINHOST_AU=1
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
    JUCE_APPLICATION_NAME_STRING="Engine"
    JUCE_APPLICATION_VERSION_STRING="0.1.0")
target_link_libraries(Engine PRIVATE
    juce::juce_audio_utils
    juce::juce_recommended_config_flags
    juce::juce_recommended_lto_flags)
