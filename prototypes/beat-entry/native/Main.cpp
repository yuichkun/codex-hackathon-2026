#include <juce_gui_extra/juce_gui_extra.h>
#include <BinaryData.h>

namespace
{
using Browser = juce::WebBrowserComponent;

std::optional<Browser::Resource> loadPage(const juce::String& path)
{
    if (path != "/")
        return std::nullopt;

    const auto* begin = reinterpret_cast<const std::byte*>(BinaryData::index_html);
    return Browser::Resource{{begin, begin + BinaryData::index_htmlSize}, "text/html"};
}

class Page final : public Browser
{
public:
    using Browser::Browser;

    bool pageAboutToLoad(const juce::String& url) override
    {
        return url == getResourceProviderRoot() || url == "about:blank";
    }
};

class Window final : public juce::DocumentWindow
{
public:
    Window() : DocumentWindow({}, juce::Colours::white, DocumentWindow::allButtons)
    {
        auto options = Browser::Options{}.withNativeIntegrationEnabled()
                                         .withResourceProvider(loadPage)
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
