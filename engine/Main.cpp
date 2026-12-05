// The native engine: hosts VST3 and Audio Unit plugins and plays the plan it is given.
//
// It knows nothing about the project. It speaks src/engine/protocol.ts over a local TCP socket,
// one JSON object per line: the host starts it with `--port <n>`, it listens on 127.0.0.1:<n>.
// It quits when the host goes away.
//
// Threads: commands are handled on the message thread. The audio thread reads an immutable plan
// (swapped under a spin lock) and per-track state that only it touches. MIDI from the keyboard
// arrives on its own thread and is queued for the audio thread.
#include <juce_audio_utils/juce_audio_utils.h>

#include <cerrno>
#include <poll.h>

using namespace juce;

namespace
{
constexpr int protocolVersion = 1;
constexpr int maxBlock = 8192;

double dbToGain (double db) { return db <= -60.0 ? 0.0 : std::pow (10.0, db / 20.0); }
double gainToDb (double gain) { return gain <= 1.0e-6 ? -120.0 : 20.0 * std::log10 (gain); }

//==============================================================================
// The built-in sound, for tracks without an instrument plugin.

struct BuiltInSound final : SynthesiserSound
{
    bool appliesToNote (int) override { return true; }
    bool appliesToChannel (int) override { return true; }
};

struct BuiltInVoice final : SynthesiserVoice
{
    bool canPlaySound (SynthesiserSound* s) override { return dynamic_cast<BuiltInSound*> (s) != nullptr; }

    void startNote (int note, float velocity, SynthesiserSound*, int) override
    {
        phase = 0.0;
        delta = MidiMessage::getMidiNoteInHertz (note) / getSampleRate();
        level = 0.18 * velocity;
        env = 0.0;
        releasing = false;
    }

    void stopNote (float, bool allowTailOff) override
    {
        if (allowTailOff && delta != 0.0)
            releasing = true;
        else
        {
            clearCurrentNote();
            delta = 0.0;
        }
    }

    void pitchWheelMoved (int) override {}
    void controllerMoved (int, int) override {}

    void renderNextBlock (AudioBuffer<float>& out, int start, int count) override
    {
        if (delta == 0.0)
            return;

        const auto attack = 1.0 / (0.004 * getSampleRate());
        const auto release = 1.0 / (0.12 * getSampleRate());

        for (int i = 0; i < count; ++i)
        {
            const auto angle = phase * MathConstants<double>::twoPi;
            const auto sample = (float) ((std::sin (angle) + 0.35 * std::sin (2.0 * angle) + 0.15 * std::sin (3.0 * angle)) * level * env);

            for (int ch = 0; ch < out.getNumChannels(); ++ch)
                out.addSample (ch, start + i, sample);

            phase += delta;
            if (phase >= 1.0)
                phase -= 1.0;

            if (releasing)
            {
                env -= release;
                if (env <= 0.0)
                {
                    clearCurrentNote();
                    delta = 0.0;
                    break;
                }
            }
            else if (env < 1.0)
                env = jmin (1.0, env + attack);
        }
    }

    double phase = 0.0, delta = 0.0, level = 0.0, env = 0.0;
    bool releasing = false;
};

//==============================================================================
// A plugin kept alive across plans.

struct PluginWindow final : DocumentWindow
{
    PluginWindow (const String& name, AudioProcessorEditor* editor, std::function<void()> closed)
        : DocumentWindow (name, Colours::black, DocumentWindow::closeButton | DocumentWindow::minimiseButton),
          onClosed (std::move (closed))
    {
        setUsingNativeTitleBar (true);
        setContentOwned (editor, true);
        setResizable (editor->isResizable(), false);
        centreWithSize (getWidth(), getHeight());
        setVisible (true);
        toFront (true);
    }

    void closeButtonPressed() override { onClosed(); }

    std::function<void()> onClosed;
};

struct Slot final : AudioProcessorParameter::Listener
{
    String id, uid, format;

    // Parameters the plugin moved itself (its own window). Declared before `plugin`: they outlive it.
    std::vector<String> paramIds;
    std::unique_ptr<std::atomic<float>[]> movedValue;
    std::unique_ptr<std::atomic<bool>[]> moved;
    std::atomic<bool> anyMoved { false };

    std::unique_ptr<AudioPluginInstance> plugin;
    std::unique_ptr<PluginWindow> window; // after `plugin`: destroyed first
    std::atomic<bool> ready { false };
    std::atomic<bool> bypass { false };
    AudioBuffer<float> buffer;
    std::map<String, int> paramIndex;
    std::map<String, float> lastParams;

    void parameterValueChanged (int index, float value) override
    {
        if (moved != nullptr && isPositiveAndBelow (index, (int) paramIds.size()))
        {
            movedValue[(size_t) index] = value;
            moved[(size_t) index] = true;
            anyMoved = true;
        }
    }

    void parameterGestureChanged (int, bool) override {}
};

//==============================================================================
// The plan as the audio thread reads it. Never changed after it is built.

struct Note { double start, length; int pitch, velocity; };
struct Controller { double at; int controller, value; };
struct Point { double at, value; bool step; };

struct Line
{
    enum Kind { volume, pan, param, controller };
    Kind kind = volume;
    std::shared_ptr<Slot> slot;
    int paramIndex = -1;
    int controllerNumber = 0;
    std::vector<Point> points;

    double at (double tick) const
    {
        if (tick <= points.front().at)
            return points.front().value;

        for (size_t i = 1; i < points.size(); ++i)
            if (tick < points[i].at)
            {
                const auto& a = points[i - 1];
                const auto& b = points[i];
                if (a.step || b.at <= a.at)
                    return a.value;
                return a.value + (b.value - a.value) * (tick - a.at) / (b.at - a.at);
            }

        return points.back().value;
    }
};

struct Sound
{
    AudioBuffer<float> samples;
    double rate = 44100.0;
};

struct Clip
{
    std::shared_ptr<Sound> sound;
    double start = 0, length = 0, offsetSec = 0, gain = 1;
};

/** What only the audio thread touches for one track, kept across plans by track id. */
struct TrackState
{
    TrackState()
    {
        for (int i = 0; i < 16; ++i)
            synth.addVoice (new BuiltInVoice());
        synth.addSound (new BuiltInSound());
        active.reserve (128);
    }

    struct Active { int pitch; double start, end; };
    std::vector<Active> active;
    size_t notesHash = 0;
    Synthesiser synth;
    MidiMessageCollector incoming; // the keyboard and auditioned notes
    std::atomic<float> peak { 0.0f };
    int lastController[128];
    bool controllersReset = false;
};

struct Track
{
    String id;
    std::shared_ptr<TrackState> state;
    std::shared_ptr<Slot> instrument;
    bool hasInstrument = false;
    std::vector<std::shared_ptr<Slot>> effects;
    double volumeDb = 0, pan = 0;
    bool mute = false, solo = false;
    std::vector<Note> notes;
    std::vector<Controller> controllers;
    std::vector<Line> lines;
    std::vector<Clip> clips;
    size_t notesHash = 0;
};

struct Plan
{
    int version = 0;
    double ppq = 960, tempo = 120;
    int numerator = 4, denominator = 4;
    bool loop = false;
    double loopStart = 0, loopLength = 0;
    bool anySolo = false;
    std::vector<Track> tracks;
};

//==============================================================================

class Engine final : public AudioIODeviceCallback,
                     public MidiInputCallback,
                     public AudioPlayHead,
                     private Thread,
                     private Timer
{
public:
    explicit Engine (int portToUse) : Thread ("link"), port (portToUse)
    {
        formats.addFormat (new VST3PluginFormat());
        formats.addFormat (new AudioUnitPluginFormat());
        audioFormats.registerBasicFormats();
        mix.setSize (2, maxBlock);
        fx.setSize (2, maxBlock);

        const auto error = devices.initialiseWithDefaultDevices (0, 2);
        if (error.isNotEmpty())
            Logger::writeToLog ("audio device: " + error);

        // A small buffer, so a key sounds as it is pressed: the default (512 frames on a Mac) is felt
        // as a lag. ENGINE_BUFFER=<frames> in the environment overrides it, for when a heavy plugin crackles.
        if (devices.getCurrentAudioDevice() != nullptr)
        {
            auto setup = devices.getAudioDeviceSetup();
            setup.bufferSize = jlimit (32, 2048, SystemStats::getEnvironmentVariable ("ENGINE_BUFFER", "128").getIntValue());
            const auto refused = devices.setAudioDeviceSetup (setup, true);
            if (refused.isNotEmpty())
                Logger::writeToLog ("audio buffer: " + refused);
        }

        devices.addAudioCallback (this);

        openMidiInputs();

        startThread();
        startTimerHz (30);
    }

    ~Engine() override
    {
        stopTimer();
        signalThreadShouldExit();
        server.close();
        if (client != nullptr)
            client->close();
        stopThread (2000);
        for (auto& input : midiInputs)
            input->stop();
        devices.removeAudioCallback (this);
        devices.closeAudioDevice();
        { const SpinLock::ScopedLockType lock (planLock); plan.reset(); }
        retired.clear();
        slots.clear();
    }

    //==============================================================================
    // Audio

    void audioDeviceAboutToStart (AudioIODevice* device) override
    {
        sampleRate = device->getCurrentSampleRate();
        blockSize = device->getCurrentBufferSizeSamples();
        Logger::writeToLog ("audio device: " + device->getName() + ", " + String (sampleRate, 0) + " Hz, "
                            + String (blockSize) + " frames");
        for (auto& [id, slot] : slots)
            if (slot->ready)
                slot->plugin->prepareToPlay (sampleRate, blockSize);
    }

    void audioDeviceStopped() override {}

    void audioDeviceIOCallbackWithContext (const float* const*, int, float* const* out, int numOut, int count,
                                           const AudioIODeviceCallbackContext&) override
    {
        ScopedNoDenormals noDenormals;
        for (int ch = 0; ch < numOut; ++ch)
            FloatVectorOperations::clear (out[ch], count);

        std::shared_ptr<Plan> current;
        {
            const SpinLock::ScopedLockType lock (planLock);
            current = plan;
        }

        if (current == nullptr || rendering.load())
            return;

        for (int done = 0; done < count;)
        {
            const auto n = jmin (maxBlock, count - done);
            float* channels[2] = { numOut > 0 ? out[0] + done : nullptr, numOut > 1 ? out[1] + done : nullptr };
            process (*current, channels, jmin (numOut, 2), n);
            done += n;
        }
    }

    Optional<PositionInfo> getPosition() const override
    {
        PositionInfo info;
        info.setBpm (headTempo.load());
        info.setTimeSignature (TimeSignature { headNumerator.load(), headDenominator.load() });
        info.setPpqPosition (position.load() / headPpq.load());
        info.setIsPlaying (playing.load());
        info.setIsRecording (false);
        info.setTimeInSeconds (position.load() / headPpq.load() * 60.0 / headTempo.load());
        return info;
    }

    /** Plays `count` samples of the plan into `out` (added), and moves the playhead. */
    void process (const Plan& p, float* const* out, int numOut, int count)
    {
        const auto ticksPerSample = p.tempo / 60.0 * p.ppq / sampleRate;
        headTempo = p.tempo;
        headPpq = p.ppq;
        headNumerator = p.numerator;
        headDenominator = p.denominator;

        const bool rolling = playing.load();
        const bool silence = allNotesOff.exchange (false);
        if (seekTo.load() >= 0.0)
            position = seekTo.exchange (-1.0);

        // The stretches of the piece this block covers: more than one when the loop wraps.
        struct Stretch { double from, to; int offset, length; bool wraps; };
        Stretch stretches[8];
        int numStretches = 0;
        auto pos = position.load();

        if (rolling)
        {
            const auto loopEnd = p.loopStart + p.loopLength;
            const bool looping = p.loop && p.loopLength > 0.0;
            if (looping && pos >= loopEnd)
                pos = p.loopStart;

            for (int offset = 0; offset < count && numStretches < 8;)
            {
                auto length = count - offset;
                bool wraps = false;
                if (looping && pos + length * ticksPerSample >= loopEnd)
                {
                    length = jlimit (1, count - offset, (int) std::ceil ((loopEnd - pos) / ticksPerSample));
                    wraps = true;
                }
                stretches[numStretches++] = { pos, pos + length * ticksPerSample, offset, length, wraps };
                offset += length;
                pos = wraps ? p.loopStart : pos + length * ticksPerSample;
            }
        }

        const auto blockStart = position.load();

        for (const auto& track : p.tracks)
        {
            auto& state = *track.state;
            midi.clear();
            state.incoming.removeNextBlockOfMessages (midi, count);

            if (! state.controllersReset)
            {
                std::fill (std::begin (state.lastController), std::end (state.lastController), -1);
                state.controllersReset = true;
            }

            const bool changed = state.notesHash != track.notesHash;
            state.notesHash = track.notesHash;

            if (silence)
            {
                release (state, 0);
                midi.addEvent (MidiMessage::controllerEvent (1, 64, 0), 0);
            }
            else if (changed)
                keepWhatStays (state, track);

            for (int s = 0; s < numStretches; ++s)
            {
                const auto& st = stretches[s];
                const auto sampleOf = [&] (double tick)
                {
                    return jlimit (st.offset, st.offset + st.length - 1, st.offset + (int) ((tick - st.from) / ticksPerSample));
                };

                auto first = std::lower_bound (track.notes.begin(), track.notes.end(), st.from,
                                               [] (const Note& note, double tick) { return note.start < tick; });
                for (auto note = first; note != track.notes.end() && note->start < st.to; ++note)
                {
                    midi.addEvent (MidiMessage::noteOn (1, note->pitch, (uint8) jlimit (1, 127, note->velocity)), sampleOf (note->start));
                    state.active.push_back ({ note->pitch, note->start, note->start + note->length });
                }

                for (size_t i = 0; i < state.active.size();)
                {
                    if (state.active[i].end < st.to)
                    {
                        midi.addEvent (MidiMessage::noteOff (1, state.active[i].pitch), sampleOf (state.active[i].end));
                        state.active[i] = state.active.back();
                        state.active.pop_back();
                    }
                    else
                        ++i;
                }

                for (const auto& c : track.controllers)
                    if (c.at >= st.from && c.at < st.to)
                        midi.addEvent (MidiMessage::controllerEvent (1, c.controller, jlimit (0, 127, c.value)), sampleOf (c.at));

                if (st.wraps)
                {
                    release (state, st.offset + st.length - 1);
                    midi.addEvent (MidiMessage::controllerEvent (1, 64, 0), st.offset + st.length - 1);
                }
            }

            auto volumeDb = track.volumeDb;
            auto pan = track.pan;
            for (const auto& line : track.lines)
            {
                if (line.points.empty())
                    continue;
                const auto value = line.at (blockStart);
                switch (line.kind)
                {
                    case Line::volume: volumeDb = value; break;
                    case Line::pan: pan = value; break;
                    case Line::param:
                        if (line.slot != nullptr && line.slot->ready && line.paramIndex >= 0)
                        {
                            auto* parameter = line.slot->plugin->getParameters()[line.paramIndex];
                            if (parameter != nullptr && std::abs (parameter->getValue() - (float) value) > 1.0e-4f)
                                parameter->setValue ((float) value);
                        }
                        break;
                    case Line::controller:
                    {
                        const auto v = jlimit (0, 127, roundToInt (value));
                        const auto number = jlimit (0, 127, line.controllerNumber);
                        if (state.lastController[number] != v)
                        {
                            state.lastController[number] = v;
                            midi.addEvent (MidiMessage::controllerEvent (1, number, v), 0);
                        }
                        break;
                    }
                }
            }

            mix.clear (0, 0, count);
            mix.clear (1, 0, count);

            if (! track.hasInstrument)
            {
                AudioBuffer<float> view (mix.getArrayOfWritePointers(), 2, count);
                state.synth.renderNextBlock (view, midi, 0, count);
            }
            else if (track.instrument != nullptr && track.instrument->ready)
                run (*track.instrument, midi, count, false);

            for (int s = 0; s < numStretches; ++s)
                for (const auto& clip : track.clips)
                    play (clip, stretches[s].from, stretches[s].offset, stretches[s].length, ticksPerSample, p);

            for (const auto& effect : track.effects)
                if (effect != nullptr && effect->ready && ! effect->bypass)
                {
                    empty.clear();
                    run (*effect, empty, count, true);
                }

            const auto gain = dbToGain (volumeDb);
            const auto left = (float) (gain * jmin (1.0, 1.0 - pan));
            const auto right = (float) (gain * jmin (1.0, 1.0 + pan));
            const bool audible = ! track.mute && (! p.anySolo || track.solo);

            if (audible)
            {
                if (numOut > 0) FloatVectorOperations::addWithMultiply (out[0], mix.getReadPointer (0), left, count);
                if (numOut > 1) FloatVectorOperations::addWithMultiply (out[1], mix.getReadPointer (1), right, count);
                const auto level = jmax (mix.getMagnitude (0, 0, count) * left, mix.getMagnitude (1, 0, count) * right);
                state.peak = jmax (state.peak.load(), level);
            }
        }

        if (numOut > 0)
        {
            auto level = 0.0f;
            for (int ch = 0; ch < numOut; ++ch)
                for (int i = 0; i < count; ++i)
                    level = jmax (level, std::abs (out[ch][i]));
            masterPeak = jmax (masterPeak.load(), level);
        }

        if (rolling)
            position = pos;
    }

    void release (TrackState& state, int sample)
    {
        for (const auto& note : state.active)
            midi.addEvent (MidiMessage::noteOff (1, note.pitch), sample);
        state.active.clear();
    }

    /** After a new plan: sounding notes the plan still has keep sounding (to their new end); the others stop. */
    void keepWhatStays (TrackState& state, const Track& track)
    {
        for (size_t i = 0; i < state.active.size();)
        {
            auto& sounding = state.active[i];
            auto note = std::lower_bound (track.notes.begin(), track.notes.end(), sounding.start,
                                          [] (const Note& n, double tick) { return n.start < tick; });
            bool stays = false;
            for (; note != track.notes.end() && note->start == sounding.start; ++note)
                if (note->pitch == sounding.pitch)
                {
                    sounding.end = note->start + note->length;
                    stays = true;
                    break;
                }

            if (stays)
                ++i;
            else
            {
                midi.addEvent (MidiMessage::noteOff (1, sounding.pitch), 0);
                sounding = state.active.back();
                state.active.pop_back();
            }
        }
    }

    /** Runs a plugin on `mix` (as an effect) or into it (as an instrument). */
    void run (Slot& slot, MidiBuffer& messages, int count, bool effect)
    {
        auto& buffer = slot.buffer;
        const auto channels = buffer.getNumChannels();
        if (channels == 0 || count > buffer.getNumSamples())
            return;

        for (int ch = 0; ch < channels; ++ch)
            buffer.clear (ch, 0, count);
        if (effect)
            for (int ch = 0; ch < jmin (2, channels); ++ch)
                buffer.copyFrom (ch, 0, mix, ch, 0, count);

        AudioBuffer<float> view (buffer.getArrayOfWritePointers(), channels, count);
        slot.plugin->processBlock (view, messages);

        const auto outputs = jmax (1, jmin (channels, slot.plugin->getTotalNumOutputChannels()));
        mix.copyFrom (0, 0, buffer, 0, 0, count);
        mix.copyFrom (1, 0, buffer, outputs > 1 ? 1 : 0, 0, count);
    }

    /** Adds the part of a sound file that falls in this stretch. */
    void play (const Clip& clip, double from, int offset, int length, double ticksPerSample, const Plan& p)
    {
        if (clip.sound == nullptr || from + length * ticksPerSample <= clip.start || from >= clip.start + clip.length)
            return;

        const auto& samples = clip.sound->samples;
        const auto secondsPerTick = 60.0 / p.tempo / p.ppq;

        for (int i = 0; i < length; ++i)
        {
            const auto tick = from + i * ticksPerSample;
            if (tick < clip.start || tick >= clip.start + clip.length)
                continue;

            const auto source = ((tick - clip.start) * secondsPerTick + clip.offsetSec) * clip.sound->rate;
            const auto index = (int) source;
            if (index < 0 || index + 1 >= samples.getNumSamples())
                continue;

            const auto frac = (float) (source - index);
            for (int ch = 0; ch < 2; ++ch)
            {
                const auto* data = samples.getReadPointer (jmin (ch, samples.getNumChannels() - 1));
                mix.addSample (ch, offset + i, (data[index] + (data[index + 1] - data[index]) * frac) * (float) clip.gain);
            }
        }
    }

    //==============================================================================
    // The keyboard

    /** Opens every MIDI input that is connected now. Called again every two seconds, so a keyboard plugged in later works. */
    void openMidiInputs()
    {
        const auto available = MidiInput::getAvailableDevices();

        for (int i = (int) midiInputs.size(); --i >= 0;)
        {
            const auto identifier = midiInputs[(size_t) i]->getIdentifier();
            bool present = false;
            for (const auto& device : available)
                present = present || device.identifier == identifier;
            if (! present)
                midiInputs.erase (midiInputs.begin() + i);
        }

        for (const auto& device : available)
        {
            bool open = false;
            for (const auto& input : midiInputs)
                open = open || input->getIdentifier() == device.identifier;

            if (! open)
                if (auto input = MidiInput::openDevice (device.identifier, this))
                {
                    input->start();
                    midiInputs.push_back (std::move (input));
                }
        }
    }

    void handleIncomingMidiMessage (MidiInput*, const MidiMessage& message) override
    {
        std::shared_ptr<TrackState> state;
        String track;
        {
            const SpinLock::ScopedLockType lock (armLock);
            state = armed;
            track = armedTrack;
        }

        if (state != nullptr && (message.isNoteOnOrOff() || message.isController() || message.isPitchWheel()))
        {
            auto copy = message;
            copy.setChannel (1);
            copy.setTimeStamp (Time::getMillisecondCounterHiRes() * 0.001);
            state->incoming.addMessageToQueue (copy);
        }

        if (! (message.isNoteOnOrOff() || message.isController()))
            return;

        const auto ticks = playing.load() ? var (position.load()) : var();
        MessageManager::callAsync ([this, message, track, ticks]
        {
            DynamicObject::Ptr body = new DynamicObject();
            if (message.isNoteOn())
            {
                body->setProperty ("type", "noteOn");
                body->setProperty ("pitch", message.getNoteNumber());
                body->setProperty ("velocity", (int) message.getVelocity());
            }
            else if (message.isNoteOff())
            {
                body->setProperty ("type", "noteOff");
                body->setProperty ("pitch", message.getNoteNumber());
            }
            else
            {
                body->setProperty ("type", "controller");
                body->setProperty ("controller", message.getControllerNumber());
                body->setProperty ("value", message.getControllerValue());
            }

            DynamicObject::Ptr event = new DynamicObject();
            event->setProperty ("ev", "midiIn");
            event->setProperty ("track", track.isEmpty() ? var() : var (track));
            event->setProperty ("ticks", ticks);
            event->setProperty ("message", var (body.get()));
            send (event);
        });
    }

    //==============================================================================
    // The link to the host

    void run() override
    {
        if (! server.createListener (port, "127.0.0.1"))
        {
            Logger::writeToLog ("cannot listen on port " + String (port));
            MessageManager::callAsync ([] { JUCEApplicationBase::quit(); });
            return;
        }

        std::unique_ptr<StreamingSocket> connection;
        while (! threadShouldExit() && connection == nullptr)
            connection.reset (server.waitForNextConnection());

        if (connection == nullptr)
            return;

        {
            const ScopedLock lock (clientLock);
            client = std::move (connection);
        }

        MessageManager::callAsync ([this]
        {
            DynamicObject::Ptr event = new DynamicObject();
            event->setProperty ("ev", "ready");
            event->setProperty ("protocol", protocolVersion);
            event->setProperty ("engine", "native");
            event->setProperty ("sampleRate", sampleRate);
            event->setProperty ("build", String (__DATE__) + " " + String (__TIME__));
            send (event);
        });

        std::string pending;
        char chunk[65536];

        while (! threadShouldExit())
        {
            const auto ready = client->waitUntilReady (true, 200);
            if (ready < 0)
                break;
            if (ready == 0)
                continue;

            const auto got = client->read (chunk, (int) sizeof (chunk), false);
            if (got <= 0)
                break;

            pending.append (chunk, (size_t) got);
            for (size_t end; (end = pending.find ('\n')) != std::string::npos;)
            {
                const auto line = String::fromUTF8 (pending.data(), (int) end);
                pending.erase (0, end + 1);
                if (line.trim().isNotEmpty())
                    MessageManager::callAsync ([this, line] { handle (line); });
            }
        }

        // The host went away.
        if (! threadShouldExit())
            MessageManager::callAsync ([] { JUCEApplicationBase::quit(); });
    }

    void send (const DynamicObject::Ptr& event)
    {
        const auto line = JSON::toString (var (event.get()), true) + "\n";
        const ScopedLock lock (clientLock);
        if (client == nullptr || ! client->isConnected())
            return;

        // The link thread reads without blocking, and that makes the socket non-blocking for writes
        // too: one write takes only what fits in the socket's buffer. A plugin's parameter list is
        // longer than that, so keep writing until the whole line is out.
        auto* bytes = line.toRawUTF8();
        auto left = (int) line.getNumBytesAsUTF8();
        const auto giveUpAt = Time::getMillisecondCounter() + 5000;

        while (left > 0)
        {
            const auto wrote = client->write (bytes, left);
            if (wrote > 0)
            {
                bytes += wrote;
                left -= wrote;
                continue;
            }

            // Half a line would break every line after it: when the host stops reading, hang up.
            const auto full = wrote < 0 && (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR);
            if (! full || Time::getMillisecondCounter() > giveUpAt)
            {
                client->close();
                return;
            }

            pollfd waiting { client->getRawSocketHandle(), POLLOUT, 0 };
            poll (&waiting, 1, 50);
        }
    }

    void fail (const String& message, const var& re = var())
    {
        DynamicObject::Ptr event = new DynamicObject();
        event->setProperty ("ev", "error");
        if (! re.isVoid())
            event->setProperty ("re", re);
        event->setProperty ("message", message);
        send (event);
    }

    void sendPosition()
    {
        DynamicObject::Ptr event = new DynamicObject();
        event->setProperty ("ev", "position");
        event->setProperty ("ticks", position.load());
        event->setProperty ("playing", playing.load());
        send (event);
    }

    void timerCallback() override
    {
        if (playing.load())
            sendPosition();

        if (++ticks % 60 == 0)
            openMidiInputs();

        if (ticks % 2 == 0)
        {
            std::shared_ptr<Plan> current;
            {
                const SpinLock::ScopedLockType lock (planLock);
                current = plan;
            }

            if (current != nullptr)
            {
                DynamicObject::Ptr levels = new DynamicObject();
                for (const auto& track : current->tracks)
                    levels->setProperty (track.id, gainToDb (track.state->peak.exchange (0.0f)));

                DynamicObject::Ptr event = new DynamicObject();
                event->setProperty ("ev", "levels");
                event->setProperty ("tracks", var (levels.get()));
                event->setProperty ("master", gainToDb (masterPeak.exchange (0.0f)));
                send (event);
            }
        }

        for (auto& [slotId, slot] : slots)
            if (slot->ready && slot->anyMoved.exchange (false))
            {
                int sent = 0;
                for (size_t i = 0; i < slot->paramIds.size() && sent < 64; ++i)
                    if (slot->moved[i].exchange (false))
                    {
                        DynamicObject::Ptr event = new DynamicObject();
                        event->setProperty ("ev", "paramChanged");
                        event->setProperty ("slot", slotId);
                        event->setProperty ("param", slot->paramIds[i]);
                        event->setProperty ("value", slot->movedValue[i].load());
                        send (event);
                        ++sent;
                    }
            }

        // Plugins taken out of the plan are destroyed here, once the audio thread has let go of them.
        for (auto it = retired.begin(); it != retired.end();)
            it = (Time::getMillisecondCounter() - it->second > 500) ? retired.erase (it) : std::next (it);
    }

    //==============================================================================
    // Commands (message thread)

    void handle (const String& line)
    {
        const auto command = JSON::parse (line);
        const auto name = command["cmd"].toString();
        const auto id = command["id"];

        if (name == "setPlan") setPlan (command["plan"]);
        else if (name == "play") { playing = true; sendPosition(); }
        else if (name == "stop") { playing = false; allNotesOff = true; sendPosition(); }
        else if (name == "seek") { seekTo = (double) command["ticks"]; allNotesOff = true; position = (double) command["ticks"]; sendPosition(); }
        else if (name == "record") {}
        else if (name == "arm") arm (command["track"]);
        else if (name == "noteOn" || name == "noteOff") audition (command, name == "noteOn");
        else if (name == "listPlugins") listPlugins (id);
        else if (name == "showPlugin") showPlugin (command["slot"].toString(), (bool) command["show"]);
        else if (name == "getParams") getParams (id, command["slot"].toString());
        else if (name == "getState") getState (id, command["slot"].toString());
        else if (name == "render") render (command);
        else if (name == "quit") JUCEApplicationBase::quit();
        else fail ("unknown command: " + name, id);
    }

    std::shared_ptr<TrackState> stateOf (const String& track)
    {
        auto& state = states[track];
        if (state == nullptr)
        {
            state = std::make_shared<TrackState>();
            state->synth.setCurrentPlaybackSampleRate (sampleRate);
            state->incoming.reset (sampleRate);
        }
        return state;
    }

    void arm (const var& track)
    {
        const SpinLock::ScopedLockType lock (armLock);
        armedTrack = track.isVoid() ? String() : track.toString();
        armed = armedTrack.isEmpty() ? nullptr : stateOf (armedTrack);
    }

    void audition (const var& command, bool on)
    {
        auto state = stateOf (command["track"].toString());
        const auto pitch = (int) command["pitch"];
        auto message = on ? MidiMessage::noteOn (1, pitch, (uint8) jlimit (1, 127, (int) command["velocity"]))
                          : MidiMessage::noteOff (1, pitch);
        message.setTimeStamp (Time::getMillisecondCounterHiRes() * 0.001);
        state->incoming.addMessageToQueue (message);
    }

    AudioPluginFormat* formatNamed (const String& name)
    {
        for (auto* format : formats.getFormats())
            if (format->getName() == (name == "AU" ? "AudioUnit" : name))
                return format;
        return nullptr;
    }

    void pluginStatus (const String& slot, const String& status, const String& message = {})
    {
        DynamicObject::Ptr event = new DynamicObject();
        event->setProperty ("ev", "pluginStatus");
        event->setProperty ("slot", slot);
        event->setProperty ("status", status);
        if (message.isNotEmpty())
            event->setProperty ("message", message);
        send (event);
    }

    static void applyParams (Slot& slot, const var& params)
    {
        if (auto* object = params.getDynamicObject())
            for (const auto& property : object->getProperties())
            {
                const auto key = property.name.toString();
                const auto value = (float) (double) property.value;
                const auto found = slot.paramIndex.find (key);
                const auto last = slot.lastParams.find (key);
                if (found == slot.paramIndex.end() || (last != slot.lastParams.end() && last->second == value))
                    continue;
                slot.lastParams[key] = value;
                if (auto* parameter = slot.plugin->getParameters()[found->second])
                    parameter->setValue (value);
            }
    }

    /** The slot for a plugin of the plan: the one already loaded, or a new one that loads in the background. */
    std::shared_ptr<Slot> slotFor (const var& wanted)
    {
        const auto id = wanted["slot"].toString();
        if (auto found = slots.find (id); found != slots.end() && found->second->uid == wanted["uid"].toString())
        {
            found->second->bypass = (bool) wanted["bypass"];
            if (found->second->ready)
                applyParams (*found->second, wanted["params"]);
            return found->second;
        }

        auto slot = std::make_shared<Slot>();
        slot->id = id;
        slot->uid = wanted["uid"].toString();
        slot->format = wanted["format"].toString();
        slot->bypass = (bool) wanted["bypass"];
        if (auto old = slots.find (id); old != slots.end())
            retired.emplace_back (old->second, Time::getMillisecondCounter());
        slots[id] = slot;
        pluginStatus (id, "loading");

        auto* format = formatNamed (slot->format);
        OwnedArray<PluginDescription> found;
        if (format != nullptr)
            format->findAllTypesForFile (found, slot->uid);

        if (found.isEmpty())
        {
            pluginStatus (id, "failed", "plugin not found: " + slot->uid);
            return slot;
        }

        const auto state = wanted["state"].toString();
        const auto params = wanted["params"];
        std::weak_ptr<Slot> weak = slot;

        formats.createPluginInstanceAsync (*found[0], sampleRate, blockSize,
            [this, weak, state, params] (std::unique_ptr<AudioPluginInstance> instance, const String& error)
            {
                auto slot = weak.lock();
                if (slot == nullptr)
                    return;

                if (instance == nullptr)
                {
                    pluginStatus (slot->id, "failed", error);
                    return;
                }

                instance->setPlayHead (this);
                instance->setRateAndBufferSizeDetails (sampleRate, blockSize);
                instance->prepareToPlay (sampleRate, jmax (blockSize, 512));

                if (state.isNotEmpty())
                {
                    MemoryOutputStream data;
                    if (Base64::convertFromBase64 (data, state))
                        instance->setStateInformation (data.getData(), (int) data.getDataSize());
                }

                const auto channels = jmax (2, instance->getTotalNumInputChannels(), instance->getTotalNumOutputChannels());
                slot->buffer.setSize (channels, maxBlock);
                slot->buffer.clear();

                int index = 0;
                for (auto* parameter : instance->getParameters())
                {
                    auto* hosted = dynamic_cast<HostedAudioProcessorParameter*> (parameter);
                    const auto paramId = hosted != nullptr ? hosted->getParameterID() : String (index);
                    slot->paramIndex[paramId] = index;
                    slot->paramIds.push_back (paramId);
                    ++index;
                }

                slot->movedValue = std::make_unique<std::atomic<float>[]> ((size_t) jmax (1, index));
                slot->moved = std::make_unique<std::atomic<bool>[]> ((size_t) jmax (1, index));
                for (int i = 0; i < index; ++i)
                    slot->moved[(size_t) i] = false;

                slot->plugin = std::move (instance);
                applyParams (*slot, params);
                for (auto* parameter : slot->plugin->getParameters())
                    parameter->addListener (slot.get());
                slot->ready = true;
                pluginStatus (slot->id, "ready");

                // Lines that move this plugin's parameters could not find them while it was loading.
                // A copy: setPlan assigns to lastSource, and a juce::var must not be assigned to itself.
                if (lastSource.isObject())
                {
                    const var again (lastSource);
                    setPlan (again);
                }
            });

        return slot;
    }

    std::shared_ptr<Sound> soundAt (const String& path)
    {
        if (auto found = sounds.find (path); found != sounds.end())
            return found->second;

        std::shared_ptr<Sound> sound;
        if (std::unique_ptr<AudioFormatReader> reader { audioFormats.createReaderFor (File (path)) })
        {
            sound = std::make_shared<Sound>();
            sound->rate = reader->sampleRate;
            sound->samples.setSize ((int) reader->numChannels, (int) reader->lengthInSamples + 1);
            sound->samples.clear();
            reader->read (&sound->samples, 0, (int) reader->lengthInSamples, 0, true, true);
        }
        else
            fail ("cannot read sound file: " + path);

        sounds[path] = sound;
        return sound;
    }

    void setPlan (const var& source)
    {
        if (current != nullptr && (int) source["version"] < current->version)
            return;

        lastSource = source;
        auto next = std::make_shared<Plan>();
        next->version = (int) source["version"];
        next->ppq = jmax (1.0, (double) source["ppq"]);
        next->tempo = jlimit (20.0, 400.0, (double) source["tempoBpm"]);
        next->numerator = jmax (1, (int) source["meter"]["numerator"]);
        next->denominator = jmax (1, (int) source["meter"]["denominator"]);
        next->loop = (bool) source["loop"]["enabled"];
        next->loopStart = (double) source["loop"]["start"];
        next->loopLength = (double) source["loop"]["length"];

        std::set<String> wanted;

        if (auto* tracks = source["tracks"].getArray())
            for (const auto& t : *tracks)
            {
                Track track;
                track.id = t["id"].toString();
                track.state = stateOf (track.id);
                track.volumeDb = (double) t["volumeDb"];
                track.pan = (double) t["pan"];
                track.mute = (bool) t["mute"];
                track.solo = (bool) t["solo"];
                next->anySolo = next->anySolo || track.solo;

                if (! t["instrument"].isVoid() && t["instrument"].isObject())
                {
                    track.hasInstrument = true;
                    track.instrument = slotFor (t["instrument"]);
                    wanted.insert (track.instrument->id);
                }

                if (auto* effects = t["effects"].getArray())
                    for (const auto& e : *effects)
                    {
                        track.effects.push_back (slotFor (e));
                        wanted.insert (track.effects.back()->id);
                    }

                if (auto* notes = t["notes"].getArray())
                {
                    track.notes.reserve ((size_t) notes->size());
                    for (const auto& n : *notes)
                    {
                        track.notes.push_back ({ (double) n["start"], (double) n["length"], (int) n["pitch"], (int) n["velocity"] });
                        const auto& note = track.notes.back();
                        track.notesHash = track.notesHash * 1000003u
                                          ^ std::hash<double>() (note.start * 131.0 + note.length * 17.0 + note.pitch * 7.0 + note.velocity);
                    }
                    std::stable_sort (track.notes.begin(), track.notes.end(),
                                      [] (const Note& a, const Note& b) { return a.start < b.start; });
                }

                if (auto* controllers = t["controllers"].getArray())
                    for (const auto& c : *controllers)
                        track.controllers.push_back ({ (double) c["at"], (int) c["controller"], (int) c["value"] });

                if (auto* lines = t["lines"].getArray())
                    for (const auto& l : *lines)
                    {
                        Line line;
                        const auto kind = l["target"]["kind"].toString();
                        line.kind = kind == "pan" ? Line::pan : kind == "param" ? Line::param : kind == "controller" ? Line::controller : Line::volume;
                        line.controllerNumber = (int) l["target"]["controller"];
                        if (line.kind == Line::param)
                            if (auto found = slots.find (l["target"]["slot"].toString()); found != slots.end())
                            {
                                line.slot = found->second;
                                if (auto index = line.slot->paramIndex.find (l["target"]["param"].toString()); index != line.slot->paramIndex.end())
                                    line.paramIndex = index->second;
                            }
                        if (auto* points = l["points"].getArray())
                            for (const auto& point : *points)
                                line.points.push_back ({ (double) point["at"], (double) point["value"], point["shape"].toString() == "step" });
                        track.lines.push_back (std::move (line));
                    }

                if (auto* audio = t["audio"].getArray())
                    for (const auto& a : *audio)
                    {
                        Clip clip;
                        clip.sound = soundAt (a["file"].toString());
                        clip.start = (double) a["start"];
                        clip.length = (double) a["length"];
                        clip.offsetSec = (double) a["offsetSec"];
                        clip.gain = dbToGain ((double) a["gainDb"]);
                        track.clips.push_back (std::move (clip));
                    }

                next->tracks.push_back (std::move (track));
            }

        for (auto it = slots.begin(); it != slots.end();)
        {
            if (wanted.count (it->first) == 0)
            {
                it->second->window.reset();
                retired.emplace_back (it->second, Time::getMillisecondCounter());
                it = slots.erase (it);
            }
            else
                ++it;
        }

        current = next;
        const SpinLock::ScopedLockType lock (planLock);
        plan = next;
    }

    void listPlugins (const var& id)
    {
        Array<var> list;
        StringArray instruments;

        for (auto* format : formats.getFormats())
        {
            const bool au = format->getName() == "AudioUnit";
            for (const auto& identifier : format->searchPathsForPlugins (format->getDefaultLocationsToSearch(), true, true))
            {
                const auto name = au ? format->getNameOfPluginFromIdentifier (identifier) : File (identifier).getFileNameWithoutExtension();
                if (au && identifier.contains ("aumu"))
                    instruments.add (name);

                DynamicObject::Ptr plugin = new DynamicObject();
                plugin->setProperty ("format", au ? "AU" : "VST3");
                plugin->setProperty ("uid", identifier);
                plugin->setProperty ("name", name);
                plugin->setProperty ("vendor", "");
                plugin->setProperty ("instrument", au ? identifier.contains ("aumu") : false);
                list.add (var (plugin.get()));
            }
        }

        // A VST3 does not say what it is until it is loaded. Its Audio Unit twin does.
        for (auto& plugin : list)
            if (plugin["format"].toString() == "VST3")
                plugin.getDynamicObject()->setProperty ("instrument", instruments.contains (plugin["name"].toString()) || knownInstrument (plugin["uid"].toString()));

        DynamicObject::Ptr event = new DynamicObject();
        event->setProperty ("ev", "plugins");
        event->setProperty ("re", id);
        event->setProperty ("plugins", list);
        send (event);
    }

    /** What the plugin's own description says, when it ships one. */
    static bool knownInstrument (const String& path)
    {
        const auto info = File (path).getChildFile ("Contents/Resources/moduleinfo.json");
        return info.existsAsFile() && info.loadFileAsString().contains ("Instrument");
    }

    void showPlugin (const String& id, bool show)
    {
        const auto found = slots.find (id);
        if (found == slots.end() || ! found->second->ready)
            return fail ("plugin is not loaded: " + id);

        auto slot = found->second;
        if (! show)
        {
            slot->window.reset();
            return;
        }

        if (slot->window == nullptr)
        {
            AudioProcessorEditor* editor = slot->plugin->hasEditor() ? slot->plugin->createEditorIfNeeded() : nullptr;
            if (editor == nullptr)
                editor = new GenericAudioProcessorEditor (*slot->plugin);

            std::weak_ptr<Slot> weak = slot;
            slot->window = std::make_unique<PluginWindow> (slot->plugin->getName(), editor, [weak]
            {
                MessageManager::callAsync ([weak] { if (auto s = weak.lock()) s->window.reset(); });
            });
        }

        Process::makeForegroundProcess();
        slot->window->toFront (true);
    }

    void getParams (const var& id, const String& slotId)
    {
        const auto found = slots.find (slotId);
        if (found == slots.end() || ! found->second->ready)
            return fail ("plugin is not loaded: " + slotId, id);

        Array<var> list;
        int index = 0;
        for (auto* parameter : found->second->plugin->getParameters())
        {
            auto* hosted = dynamic_cast<HostedAudioProcessorParameter*> (parameter);
            DynamicObject::Ptr info = new DynamicObject();
            info->setProperty ("id", hosted != nullptr ? hosted->getParameterID() : String (index));
            info->setProperty ("name", parameter->getName (64));
            info->setProperty ("value", parameter->getValue());
            info->setProperty ("text", parameter->getCurrentValueAsText() + (parameter->getLabel().isNotEmpty() ? " " + parameter->getLabel() : String()));
            info->setProperty ("default", parameter->getDefaultValue());
            list.add (var (info.get()));
            ++index;
        }

        DynamicObject::Ptr event = new DynamicObject();
        event->setProperty ("ev", "params");
        event->setProperty ("re", id);
        event->setProperty ("slot", slotId);
        event->setProperty ("params", list);
        send (event);
    }

    void getState (const var& id, const String& slotId)
    {
        const auto found = slots.find (slotId);
        if (found == slots.end() || ! found->second->ready)
            return fail ("plugin is not loaded: " + slotId, id);

        MemoryBlock data;
        found->second->plugin->getStateInformation (data);

        DynamicObject::Ptr event = new DynamicObject();
        event->setProperty ("ev", "state");
        event->setProperty ("re", id);
        event->setProperty ("slot", slotId);
        event->setProperty ("state", Base64::toBase64 (data.getData(), data.getSize()));
        send (event);
    }

    /** Plays a range into a sound file faster than real time and measures it. */
    void render (const var& command)
    {
        const auto id = command["id"];
        if (current == nullptr)
            return fail ("no plan to render", id);

        const auto from = (double) command["start"];
        const auto length = (double) command["length"];
        const File file (command["file"].toString());

        auto copy = std::make_shared<Plan> (*current);
        copy->loop = false;
        if (auto* only = command["tracks"].getArray())
            for (auto& track : copy->tracks)
                track.mute = track.mute || ! only->contains (track.id);

        const bool wasPlaying = playing.load();
        const auto wasAt = position.load();

        rendering = true;
        Thread::sleep (30); // let the audio thread leave the block it is in
        for (auto& [slotId, slot] : slots)
            if (slot->ready)
                slot->plugin->setNonRealtime (true);

        allNotesOff = true;
        position = from;
        playing = true;

        const auto ticksPerSample = copy->tempo / 60.0 * copy->ppq / sampleRate;
        const auto total = (int64) (length / ticksPerSample) + (int64) sampleRate; // one second for tails
        AudioBuffer<float> block (2, 512);
        double peak = 0.0, sum = 0.0;

        std::unique_ptr<AudioFormatWriter> writer;
        if (file.getFullPathName().isNotEmpty())
        {
            file.deleteFile();
            file.getParentDirectory().createDirectory();
            if (auto stream = std::make_unique<FileOutputStream> (file); stream->openedOk())
            {
                WavAudioFormat wav;
                writer.reset (wav.createWriterFor (stream.get(), sampleRate, 2, 24, {}, 0));
                if (writer != nullptr)
                    stream.release();
            }
        }

        for (int64 done = 0; done < total; done += 512)
        {
            if (position.load() >= from + length)
                playing = false;

            block.clear();
            float* channels[2] = { block.getWritePointer (0), block.getWritePointer (1) };
            process (*copy, channels, 2, 512);

            peak = jmax (peak, (double) block.getMagnitude (0, 512));
            for (int ch = 0; ch < 2; ++ch)
                for (int i = 0; i < 512; ++i)
                    sum += (double) block.getSample (ch, i) * block.getSample (ch, i);

            if (writer != nullptr)
                writer->writeFromAudioSampleBuffer (block, 0, 512);
        }

        writer.reset();
        for (auto& [slotId, slot] : slots)
            if (slot->ready)
                slot->plugin->setNonRealtime (false);

        allNotesOff = true;
        position = wasAt;
        playing = wasPlaying;
        rendering = false;

        DynamicObject::Ptr event = new DynamicObject();
        event->setProperty ("ev", "rendered");
        event->setProperty ("re", id);
        event->setProperty ("file", file.getFullPathName());
        event->setProperty ("peakDb", gainToDb (peak));
        event->setProperty ("rmsDb", gainToDb (std::sqrt (sum / (double) jmax ((int64) 1, total * 2))));
        event->setProperty ("seconds", (double) total / sampleRate);
        send (event);
    }

private:
    int port;
    AudioDeviceManager devices;
    AudioPluginFormatManager formats;
    AudioFormatManager audioFormats;
    std::vector<std::unique_ptr<MidiInput>> midiInputs;
    double sampleRate = 48000.0;
    int blockSize = 512;

    StreamingSocket server;
    std::unique_ptr<StreamingSocket> client;
    CriticalSection clientLock;

    SpinLock planLock;
    std::shared_ptr<Plan> plan;    // read by the audio thread
    std::shared_ptr<Plan> current; // the same, for the message thread
    var lastSource;                // the plan as it was sent
    std::map<String, std::shared_ptr<Slot>> slots;
    std::vector<std::pair<std::shared_ptr<Slot>, uint32>> retired;
    std::map<String, std::shared_ptr<TrackState>> states;
    std::map<String, std::shared_ptr<Sound>> sounds;

    SpinLock armLock;
    std::shared_ptr<TrackState> armed;
    String armedTrack;

    std::atomic<bool> playing { false }, allNotesOff { false }, rendering { false };
    std::atomic<double> position { 0.0 }, seekTo { -1.0 };
    std::atomic<double> headTempo { 120.0 }, headPpq { 960.0 };
    std::atomic<int> headNumerator { 4 }, headDenominator { 4 };
    std::atomic<float> masterPeak { 0.0f };

    AudioBuffer<float> mix, fx;
    MidiBuffer midi, empty;
    int ticks = 0;
};

//==============================================================================

class EngineApp final : public JUCEApplication
{
public:
    const String getApplicationName() override { return "Engine"; }
    const String getApplicationVersion() override { return "0.1.0"; }
    bool moreThanOneInstanceAllowed() override { return true; }

    void initialise (const String&) override
    {
        const auto args = getCommandLineParameterArray();
        const auto index = args.indexOf ("--port");
        const auto port = index >= 0 && index + 1 < args.size() ? args[index + 1].getIntValue() : 0;

        if (port <= 0)
        {
            std::cerr << "usage: Engine --port <n>" << std::endl;
            quit();
            return;
        }

        engine = std::make_unique<Engine> (port);
    }

    void shutdown() override { engine.reset(); }

private:
    std::unique_ptr<Engine> engine;
};
} // namespace

START_JUCE_APPLICATION (EngineApp)
