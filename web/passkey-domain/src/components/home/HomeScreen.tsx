"use client";
/**
 * The signed-in home, wired to the real browser: the controller, the refresh schedule, the microphone, audio playback and the
 * chime. Everything that touches `window` lives here; `HomeView` and the controller stay pure.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { HomeController, type HomeEvent, type HomeState } from "../../home/controller.ts";
import type { Invite } from "../../invite/invite.ts";
import { chime, setSoundEnabled, soundEnabled, webAudioPlayer } from "../../home/sound.ts";
import { MAX_VOICE_MS, RECORD_FAILURE_KEY, RecordError, VOICE_MIME, VoiceRecorder } from "../../home/voice.ts";
import { t } from "../../lib/copy.ts";
import { browserTextStore } from "../../wallet/balance.ts";
import { createBrowserActions, createBrowserRelay } from "../../wallet/browser.ts";
import type { StoredWallet } from "../../wallet/walletStore.ts";
import { HomeView } from "./HomeView.tsx";
import type { HomeActions, VoiceUi } from "./types.ts";

const REFRESH_MS = 8_000;
const SUCCESS_MS = 3_200;

/** The open microphone: the stream, and how to let it go (the little red dot goes away when its tracks stop). */
interface Microphone { stream: MediaStream; stop(): void }

function browserRecorder(): VoiceRecorder {
  return new VoiceRecorder({
    canRecord: () => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(VOICE_MIME),
    openMicrophone: async (): Promise<Microphone> => {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      return { stream, stop: () => stream.getTracks().forEach((track) => track.stop()) };
    },
    createRecorder: (mic) => {
      const rec = new MediaRecorder((mic as Microphone).stream, { mimeType: VOICE_MIME });
      const like = {
        ondata: null as ((b: Blob) => void) | null, onstop: null as (() => void) | null, onerror: null as (() => void) | null,
        start: () => rec.start(),
        stop: () => { if (rec.state !== "inactive") rec.stop(); },
      };
      rec.ondataavailable = (e) => like.ondata?.(e.data);
      rec.onstop = () => like.onstop?.();
      rec.onerror = () => like.onerror?.();
      return like;
    },
    now: () => Date.now(),
    later: (ms, fn) => { const id = window.setTimeout(fn, ms); return () => window.clearTimeout(id); },
    bytesOf: async (blob) => new Uint8Array(await blob.arrayBuffer()),
  });
}

export default function HomeScreen({ wallet, tag, invite }: { wallet: StoredWallet; tag: string | null; invite: Invite }) {
  const texts = useMemo(() => browserTextStore(), []);
  const controller = useMemo(() => {
    const { actions, social } = createBrowserActions(wallet);
    return { actions, home: new HomeController({ actions, relay: createBrowserRelay(), social, texts, me: { address: wallet.cAddress, tag }, online: () => navigator.onLine }) };
  }, [wallet, tag, texts]);
  const { home } = controller;

  const [state, setState] = useState<HomeState>(home.state);
  const [now, setNow] = useState(() => Date.now());
  const [sound, setSound] = useState(() => soundEnabled(texts));
  const [voice, setVoice] = useState<VoiceUi>({ recorder: "idle", problem: null, playing: null, loading: null });
  const recorder = useRef<VoiceRecorder | null>(null);
  const holding = useRef(false);
  const audio = useRef<{ el: HTMLAudioElement; url: string } | null>(null);
  const player = useRef<ReturnType<typeof webAudioPlayer> | null>(null);
  const invited = useRef(false);
  const [notice, setNotice] = useState<string | null>(null);

  const playChime = (): void => {
    player.current ??= webAudioPlayer();
    chime({ enabled: () => soundEnabled(texts), visible: () => document.visibilityState === "visible", play: player.current });
  };

  useEffect(() => home.subscribe(setState), [home]);

  useEffect(() => {
    const onEvent = (e: HomeEvent): void => {
      if (e.kind === "sent" && e.success.mode === "hiy") playChime();
      if (e.kind === "received") playChime();
    };
    return home.onEvent(onEvent);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [home]);

  // Live updates: read every few seconds while the page is showing, and at once when it comes back or the network does.
  useEffect(() => {
    const go = (): void => { setNow(Date.now()); if (document.visibilityState === "visible") void home.refresh(); };
    go();
    const tick = window.setInterval(go, REFRESH_MS);
    const up = (): void => { home.setOnline(true); go(); };
    const down = (): void => home.setOnline(false);
    document.addEventListener("visibilitychange", go);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.clearInterval(tick);
      document.removeEventListener("visibilitychange", go);
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, [home]);

  // A person's invite link opens their thread once, after the lists are first read.
  useEffect(() => {
    if (invited.current || !state.loaded || invite.kind === "invalid") return;
    if (invite.kind === "person") { invited.current = true; void home.find(invite.tag); return; }
    // A hiyve's link needs the day's session to read hiyves; it waits until the person has turned that on.
    if (state.sessionOpen) { invited.current = true; home.openHiyve(invite.id); }
  }, [invite, state.loaded, state.sessionOpen, home]);

  // The success screen leaves by itself.
  useEffect(() => {
    if (state.success === null) return;
    const id = window.setTimeout(() => home.dismissSuccess(), SUCCESS_MS);
    return () => window.clearTimeout(id);
  }, [state.success, home]);

  const stopAudio = (): void => {
    if (audio.current === null) return;
    audio.current.el.pause();
    URL.revokeObjectURL(audio.current.url);
    audio.current = null;
    setVoice((v) => ({ ...v, playing: null }));
  };
  useEffect(() => () => { stopAudio(); recorder.current?.abandon(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const actions: HomeActions = useMemo(() => ({
    select: (address) => { stopAudio(); home.select(address === null ? null : { kind: "face", address }); },
    openSheet: (to, mode) => home.openSheet(to, mode),
    closeSheet: () => { recorder.current?.abandon(); setVoice((v) => ({ ...v, recorder: "idle", problem: null })); home.closeSheet(); },
    key: (k) => home.key(k),
    setReason: (text) => home.setReason(text),
    setMode: (mode) => home.setMode(mode),
    submit: () => void home.submitSheet(),
    find: (text) => void home.find(text),
    unlock: () => void home.unlock(),
    payAsk: (ask) => home.payAsk(ask),
    declineAsk: (ask) => void home.declineAsk(ask),
    cancelAsk: (ask) => void home.cancelAsk(ask),
    dismissSuccess: () => home.dismissSuccess(),
    toggleSound: () => { const next = !soundEnabled(texts); setSoundEnabled(texts, next); setSound(next); },
    shareTag: () => {
      if (tag === null) return;
      const link = `${window.location.origin}/@${tag}`;
      void navigator.clipboard?.writeText(link).then(() => { setNotice(t("web.home.share.copied")); window.setTimeout(() => setNotice(null), 2500); }, () => undefined);
    },
    openPanel: (panel) => home.openPanel(panel),
    closePanel: () => home.closePanel(),
    getTestMoney: () => void home.getTestMoney(),
    choosePicture: (file) => void home.choosePicture(file),
    removePicture: () => void home.removePicture(),
    copyAddress: () => { void navigator.clipboard?.writeText(wallet.cAddress).then(() => undefined, () => undefined); },
    voiceStart: () => {
      holding.current = true;
      recorder.current ??= browserRecorder();
      setVoice((v) => ({ ...v, problem: null }));
      void recorder.current.begin().then(
        () => {
          // Let go before the microphone was ready: stop at once, and the take is "short".
          if (!holding.current) { void recorder.current?.finish().catch(() => undefined); return; }
          setVoice((v) => ({ ...v, recorder: "recording" }));
          window.setTimeout(() => { if (recorder.current?.recording !== true) setVoice((v) => ({ ...v, recorder: "idle" })); }, MAX_VOICE_MS + 500);
        },
        (e: unknown) => setVoice((v) => ({ ...v, recorder: "idle", problem: RECORD_FAILURE_KEY[e instanceof RecordError ? e.failure : "failed"] })),
      );
    },
    voiceEnd: () => {
      holding.current = false;
      const r = recorder.current;
      if (r === null || !r.recording) return;
      setVoice((v) => ({ ...v, recorder: "idle" }));
      r.finish().then(
        (clip) => home.setVoice(clip),
        (e: unknown) => setVoice((v) => ({ ...v, problem: RECORD_FAILURE_KEY[e instanceof RecordError ? e.failure : "failed"] })),
      );
    },
    removeVoice: () => home.setVoice(null),
    openHiyve: (id) => { stopAudio(); home.openHiyve(id); },
    openNewHiyve: () => home.openNewHiyve(),
    closeNewHiyve: () => home.closeNewHiyve(),
    setHiyveName: (name) => home.setHiyveName(name),
    addMember: (tag) => void home.addMember(tag),
    removeMember: (address) => home.removeMember(address),
    submitNewHiyve: () => void home.submitNewHiyve(),
    openBill: (id) => home.openBill(id),
    closeBill: () => home.closeBill(),
    setBillTitle: (v) => home.setBillTitle(v),
    setBillTotal: (v) => home.setBillTotal(v),
    toggleOwing: (a) => home.toggleOwing(a),
    setIncludeMe: (on) => home.setIncludeMe(on),
    submitBill: () => void home.submitBill(),
    payShare: (bill) => home.payShare(bill),
    openPicker: (id, mode) => home.openPicker(id, mode),
    closePicker: () => home.closePicker(),
    pickMember: (a) => home.pickMember(a),
    playVoice: (id) => {
      if (audio.current !== null) {
        const same = voice.playing === id;
        stopAudio();
        if (same) return;
      }
      setVoice((v) => ({ ...v, loading: id, problem: null }));
      controller.actions.downloadVoice(id).then(
        (bytes) => {
          const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: VOICE_MIME }));
          const el = new Audio(url);
          audio.current = { el, url };
          el.onended = stopAudio;
          el.onerror = () => { stopAudio(); setVoice((v) => ({ ...v, problem: "voice.error.play" })); };
          setVoice((v) => ({ ...v, loading: null, playing: id }));
          void el.play().catch(() => { stopAudio(); setVoice((v) => ({ ...v, problem: "voice.error.play" })); });
        },
        () => setVoice((v) => ({ ...v, loading: null, problem: "voice.error.play" })),
      );
    },
  }), [home, controller, texts, tag, voice.playing]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <HomeView
      state={state}
      faces={home.faces()}
      nameOf={(a) => home.nameOf(a)}
      now={now}
      actions={actions}
      voice={voice}
      soundOn={sound}
      notice={notice}
      sheetAmount={home.sheetAmount()}
      sheetProblem={home.sheetProblem()}
    />
  );
}
