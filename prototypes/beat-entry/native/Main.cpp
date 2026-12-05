#include <juce_gui_extra/juce_gui_extra.h>
#include <BinaryData.h>

namespace
{
using Browser = juce::WebBrowserComponent;

std::optional<Browser::Resource> loadResource(const juce::String& requestPath)
{
    // WebView2 includes the query in a resource request; WebKit supplies the path.
    const auto path = requestPath.upToFirstOccurrenceOf("?", false, false);
    struct Asset
    {
        const char* path;
        const char* type;
        const char* data;
        int size;
    };

    const Asset assets[] = {
        {"/", "text/html", BinaryData::index_html, BinaryData::index_htmlSize},
        {"/app.js", "text/javascript", BinaryData::app_js, BinaryData::app_jsSize},
        {"/calibration-data.js", "text/javascript", BinaryData::calibrationdata_js, BinaryData::calibrationdata_jsSize},
        {"/calibration.js", "text/javascript", BinaryData::calibration_js, BinaryData::calibration_jsSize},
        {"/calibration.css", "text/css", BinaryData::calibration_css, BinaryData::calibration_cssSize},
        {"/sequence-generator.js", "text/javascript", BinaryData::sequencegenerator_js, BinaryData::sequencegenerator_jsSize},
        {"/sequence-input.js", "text/javascript", BinaryData::sequenceinput_js, BinaryData::sequenceinput_jsSize},
        {"/sequence-input.css", "text/css", BinaryData::sequenceinput_css, BinaryData::sequenceinput_cssSize},
        {"/rhythm.js", "text/javascript", BinaryData::rhythm_js, BinaryData::rhythm_jsSize},
        {"/performances.js", "text/javascript", BinaryData::performances_js, BinaryData::performances_jsSize},
        {"/groove-examples.js", "text/javascript", BinaryData::grooveexamples_js, BinaryData::grooveexamples_jsSize},
        {"/timeline.js", "text/javascript", BinaryData::timeline_js, BinaryData::timeline_jsSize},
        {"/candidates.js", "text/javascript", BinaryData::candidates_js, BinaryData::candidates_jsSize},
        {"/inpaint.js", "text/javascript", BinaryData::inpaint_js, BinaryData::inpaint_jsSize},
        {"/transport.js", "text/javascript", BinaryData::transport_js, BinaryData::transport_jsSize},
        {"/timeline.css", "text/css", BinaryData::timeline_css, BinaryData::timeline_cssSize},
        {"/candidates.css", "text/css", BinaryData::candidates_css, BinaryData::candidates_cssSize},
        {"/inpaint.css", "text/css", BinaryData::inpaint_css, BinaryData::inpaint_cssSize},
        {"/audio/drums.js", "text/javascript", BinaryData::drums_js, BinaryData::drums_jsSize},
        {"/audio/midi-input.js", "text/javascript", BinaryData::midiinput_js, BinaryData::midiinput_jsSize},
        {"/audio/kick.wav", "audio/wav", BinaryData::kick_wav, BinaryData::kick_wavSize},
        {"/audio/snare.wav", "audio/wav", BinaryData::snare_wav, BinaryData::snare_wavSize},
        {"/audio/hat.wav", "audio/wav", BinaryData::hat_wav, BinaryData::hat_wavSize}
    };

    for (const auto& asset : assets)
    {
        if (path == asset.path)
        {
            const auto* begin = reinterpret_cast<const std::byte*>(asset.data);
            // WebKitGTK's custom URI scheme can ignore HTML encoding declarations.
            // The UTF-8 signature lets the page and its classic scripts decode Japanese.
            std::vector<std::byte> bytes;
            if (path == "/")
                bytes = {std::byte{0xef}, std::byte{0xbb}, std::byte{0xbf}};
            bytes.insert(bytes.end(), begin, begin + asset.size);
            return Browser::Resource{std::move(bytes), asset.type};
        }
    }

    return std::nullopt;
}

class Page final : public Browser
{
public:
    using Browser::Browser;

    bool pageAboutToLoad(const juce::String& url) override
    {
        const auto& root = getResourceProviderRoot();
        return url == root || url == root + "?calibration=1" || url == "about:blank";
    }
};

class Window final : public juce::DocumentWindow
{
public:
    Window() : DocumentWindow({}, juce::Colours::white, DocumentWindow::allButtons)
    {
        auto options = Browser::Options{}.withNativeIntegrationEnabled()
                                         .withResourceProvider(loadResource)
                                         .withKeepPageLoadedWhenBrowserIsHidden();
       #if JUCE_WINDOWS
        options = options.withBackend(Browser::Options::Backend::webview2);
       #endif

        setUsingNativeTitleBar(true);
        auto* browser = new Page(options);
        setContentOwned(browser, false);
        setResizable(true, false);
        centreWithSize(1024, 680);
        setVisible(true);
        browser->goToURL(Browser::getResourceProviderRoot());
    }

    void closeButtonPressed() override
    {
        juce::JUCEApplication::getInstance()->systemRequestedQuit();
    }
};

class BeatEntry final : public juce::JUCEApplication
{
public:
    const juce::String getApplicationName() override { return "BeatEntry"; }
    const juce::String getApplicationVersion() override { return "0.1.0"; }
    void initialise(const juce::String&) override { window = std::make_unique<Window>(); }
    void shutdown() override { window.reset(); }

private:
    std::unique_ptr<Window> window;
};
}

START_JUCE_APPLICATION(BeatEntry)
