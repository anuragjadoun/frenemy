import { ArrowLeft, Camera, Check, Crosshair, Play, UserPlus } from 'lucide-react';
import QRCode from 'qrcode';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { describeColorName } from '../lib/colorMatch';
import { isLanAnswerCode } from '../lib/lanCodec';
import {
  queryCameraPermissionState,
  requestCameraUnlock,
  splitLanErrorAndDiag,
} from '../lib/network';
import {
  ConnectionQuality,
  DetectionStrictness,
  HSV,
  MAX_PLAYERS,
  MatchDurationOption,
  MatchSettings,
  RoomState,
} from '../types';
import { BrandLogo } from './BrandLogo';
import { ColorScanner } from './ColorScanner';
import { LanQrScanner } from './LanQrScanner';

interface LobbyScreenProps {
  room: RoomState;
  selfId: string;
  isHost: boolean;
  selfQuality: ConnectionQuality;
  onUpdateSettings: (next: MatchSettings) => void;
  onSaveColor: (colorHex: string, hsv: HSV) => void;
  onToggleReady: () => void;
  onStartMatch: (force?: boolean) => void;
  onLeaveRoom: () => void;
  noticeMessage: string | null;
  onCreateLanOffer?: () => Promise<{ pairId: string; code: string }>;
  onAcceptLanAnswer?: (
    pairId: string,
    answerCode: string
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  onCancelLanOffer?: (pairId?: string) => void;
  pairSuccessTick?: number;
  pairError?: { pairId: string; message: string } | null;
}

const HP_OPTIONS = [50, 75, 100, 150];
const DAMAGE_OPTIONS = [10, 20, 25, 34, 50];
const DURATION_OPTIONS: { label: string; value: MatchDurationOption }[] = [
  { label: '1m', value: 60 },
  { label: '3m', value: 180 },
  { label: '5m', value: 300 },
  { label: 'Open', value: 0 },
];
const STRICTNESS_OPTIONS: { label: string; value: DetectionStrictness }[] = [
  { label: 'Strict', value: 'strict' },
  { label: 'Normal', value: 'normal' },
  { label: 'Forgiving', value: 'forgiving' },
];

type PairingStep =
  | 'idle'
  | 'camera-prompt'
  | 'generating'
  | 'show-offer'
  | 'scan-answer'
  | 'connecting'
  | 'error';

function copyFallback(text: string): boolean {
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function LobbyScreen({
  room,
  selfId,
  isHost,
  selfQuality,
  onUpdateSettings,
  onSaveColor,
  onToggleReady,
  onStartMatch,
  onLeaveRoom,
  noticeMessage,
  onCreateLanOffer,
  onAcceptLanAnswer,
  onCancelLanOffer,
  pairSuccessTick = 0,
  pairError = null,
}: LobbyScreenProps) {
  const [scannerMode, setScannerMode] = useState<'scan' | 'test' | null>(null);

  // Host LAN QR pairing state
  const [pairingStep, setPairingStep] = useState<PairingStep>('idle');
  const [activePairId, setActivePairId] = useState<string | null>(null);
  const [offerCode, setOfferCode] = useState<string>('');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [pairingErrorMsg, setPairingErrorMsg] = useState<string | null>(null);
  const [pairingErrorDiag, setPairingErrorDiag] = useState<string | null>(null);
  const [copiedOffer, setCopiedOffer] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteValue, setPasteValue] = useState('');
  const [pasteError, setPasteError] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const genTimeoutRef = useRef<number | null>(null);
  const pairingRunIdRef = useRef(0);
  const handlingScanRef = useRef(false);
  const lastSuccessTickRef = useRef(pairSuccessTick);

  const clearGenTimeout = useCallback(() => {
    if (genTimeoutRef.current !== null) {
      window.clearTimeout(genTimeoutRef.current);
      genTimeoutRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      pairingRunIdRef.current += 1;
      clearGenTimeout();
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, [clearGenTimeout]);

  // Auto-close pairing UI as soon as the friend's DataChannel opens
  useEffect(() => {
    if (pairSuccessTick !== lastSuccessTickRef.current) {
      lastSuccessTickRef.current = pairSuccessTick;
      pairingRunIdRef.current += 1;
      handlingScanRef.current = false;
      clearGenTimeout();
      setPairingStep('idle');
      setActivePairId(null);
      setOfferCode('');
      setQrDataUrl('');
      setPairingErrorMsg(null);
      setPairingErrorDiag(null);
      setPasteOpen(false);
      setPasteValue('');
      setPasteError(null);
    }
  }, [pairSuccessTick, clearGenTimeout]);

  // Surface Wi-Fi pairing watchdog error if connection stalls after scanning answer
  useEffect(() => {
    if (pairError && (!activePairId || pairError.pairId === activePairId)) {
      handlingScanRef.current = false;
      clearGenTimeout();
      const parsed = splitLanErrorAndDiag(pairError.message);
      setPairingErrorMsg(parsed.message);
      setPairingErrorDiag(parsed.diag);
      setPairingStep('error');
    }
  }, [pairError, activePairId, clearGenTimeout]);

  const me = room.players.find((p) => p.id === selfId);
  const allColorsLocked =
    room.players.length > 0 && room.players.every((p) => Boolean(p.colorHex));
  const missingColorsCount = room.players.filter((p) => !p.colorHex).length;
  const roomFull = room.players.length >= MAX_PLAYERS;

  const generateOfferQr = useCallback(async () => {
    if (!onCreateLanOffer) return;
    const runId = ++pairingRunIdRef.current;
    handlingScanRef.current = false;
    clearGenTimeout();

    setOfferCode('');
    setQrDataUrl('');
    setPairingErrorMsg(null);
    setPairingErrorDiag(null);
    setPasteOpen(false);
    setPasteValue('');
    setPasteError(null);
    setCopiedOffer(false);
    setPairingStep('generating');

    // Hard 6-second safety cap so UI can never stay stuck on "Preparing Wi-Fi QR..."
    genTimeoutRef.current = window.setTimeout(() => {
      genTimeoutRef.current = null;
      if (pairingRunIdRef.current !== runId) return;
      pairingRunIdRef.current += 1;
      setPairingErrorMsg('Could not prepare Wi-Fi QR in time. Tap Retry QR.');
      setPairingErrorDiag(
        'Diag: host | L:host:none | R:host:none | ice:none | sig:none | dc:none | offer-timeout'
      );
      setPairingStep('error');
    }, 6000);

    let pairId = '';
    let code = '';

    try {
      const created = await onCreateLanOffer();
      if (pairingRunIdRef.current !== runId) {
        return;
      }
      pairId = created.pairId;
      code = created.code;

      if (!code || code.trim().length < 20) {
        clearGenTimeout();
        setPairingErrorMsg('Could not encode Wi-Fi pairing code. Tap Retry QR.');
        setPairingErrorDiag(
          'Diag: host | L:host:none | R:host:none | ice:none | sig:none | dc:none | encode-fail'
        );
        setPairingStep('error');
        return;
      }

      setActivePairId(pairId);
      setOfferCode(code);
    } catch (err) {
      clearGenTimeout();
      if (pairingRunIdRef.current !== runId) return;
      const errObj = err as { message?: string; refCode?: string; diag?: string } | null;
      const parsed = splitLanErrorAndDiag(errObj?.message);
      setPairingErrorMsg(
        parsed.message || 'Could not generate Wi-Fi QR code. Tap Retry QR.'
      );
      setPairingErrorDiag(
        errObj?.diag ??
          parsed.diag ??
          `Diag: host | L:host:none | R:host:none | ice:none | sig:none | dc:none | ${
            errObj?.refCode ?? 'offer-timeout'
          }`
      );
      setPairingStep('error');
      return;
    }

    try {
      const dataUrl = await QRCode.toDataURL(code, {
        errorCorrectionLevel: 'L',
        margin: 3,
        width: 280,
        color: {
          dark: '#0D0D0F',
          light: '#FFFFFF',
        },
      });
      if (pairingRunIdRef.current !== runId) return;
      if (!dataUrl || !dataUrl.startsWith('data:image/')) {
        throw new Error('Empty QR image');
      }
      clearGenTimeout();
      setQrDataUrl(dataUrl);
      setPairingStep('show-offer');
    } catch {
      clearGenTimeout();
      if (pairingRunIdRef.current !== runId) return;
      setPairingErrorMsg(
        'Could not render QR image. Use Copy code below or tap Retry QR.'
      );
      setPairingErrorDiag(
        'Diag: host | L:host:none | R:host:none | ice:none | sig:none | dc:none | qr-fail'
      );
      setPairingStep('error');
    }
  }, [clearGenTimeout, onCreateLanOffer]);

  const startAddFriend = useCallback(async () => {
    if (!onCreateLanOffer) return;
    setPairingErrorMsg(null);
    setPairingErrorDiag(null);

    const permState = await queryCameraPermissionState();
    if (permState === 'prompt') {
      setPairingStep('camera-prompt');
      return;
    }

    await generateOfferQr();
  }, [generateOfferQr, onCreateLanOffer]);

  const handleAllowCameraAndShowQr = useCallback(async () => {
    await requestCameraUnlock();
    await generateOfferQr();
  }, [generateOfferQr]);

  const handleCancelPairing = useCallback(() => {
    pairingRunIdRef.current += 1;
    handlingScanRef.current = false;
    clearGenTimeout();
    if (activePairId) {
      onCancelLanOffer?.(activePairId);
    } else {
      onCancelLanOffer?.();
    }
    setPairingStep('idle');
    setActivePairId(null);
    setOfferCode('');
    setQrDataUrl('');
    setPairingErrorMsg(null);
    setPairingErrorDiag(null);
    setPasteOpen(false);
    setPasteValue('');
    setPasteError(null);
  }, [activePairId, clearGenTimeout, onCancelLanOffer]);

  const handleAcceptAnswerCode = useCallback(
    async (raw: string) => {
      if (!onAcceptLanAnswer || handlingScanRef.current) return;
      handlingScanRef.current = true;
      setPairingErrorMsg(null);
      setPairingErrorDiag(null);
      setPasteError(null);
      setPairingStep('connecting');

      const result = await onAcceptLanAnswer(activePairId ?? '', raw);
      if (!result.ok) {
        handlingScanRef.current = false;
        const parsed = splitLanErrorAndDiag(result.error);
        setPairingErrorMsg(parsed.message);
        setPairingErrorDiag(parsed.diag);
        setPairingStep('error');
      }
    },
    [activePairId, onAcceptLanAnswer]
  );

  const handlePasteSubmit = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = pasteValue.replace(/\s+/g, '');
    if (!isLanAnswerCode(cleaned)) {
      setPasteError('Please paste the exact reply code (starts with FA1:).');
      return;
    }
    setPasteOpen(false);
    void handleAcceptAnswerCode(cleaned);
  };

  const handleCopyOffer = async () => {
    if (!offerCode) return;
    let ok = false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(offerCode);
        ok = true;
      } catch {
        ok = copyFallback(offerCode);
      }
    } else {
      ok = copyFallback(offerCode);
    }

    if (ok) {
      setCopiedOffer(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopiedOffer(false), 1800);
    }
  };

  const qualityLabel = (quality: ConnectionQuality, connected: boolean) => {
    if (!connected) return 'Reconnecting';
    if (quality === 'weak') return 'Weak';
    if (quality === 'reconnecting') return 'Reconnecting';
    return 'Wi-Fi';
  };

  const qualityColor = (quality: ConnectionQuality, connected: boolean) => {
    if (!connected || quality === 'reconnecting') return 'bg-[#C81E2B]';
    if (quality === 'weak') return 'bg-[#8B8E96]';
    return 'bg-[#0D0D0F]';
  };

  return (
    <div className="safe-top safe-bottom safe-x flex min-h-[100dvh] w-full max-w-full flex-col overflow-x-hidden bg-[#FAFAFB] text-[#0D0D0F]">
      {/* Seamless Header */}
      <header className="mx-auto flex w-full max-w-md min-w-0 items-center justify-between gap-2 border-b border-[#E5E6EA] px-5 py-3.5">
        <button
          type="button"
          onClick={onLeaveRoom}
          className="inline-flex min-h-[44px] shrink-0 items-center gap-1 pr-2 text-[13px] font-semibold text-[#5D6068] transition-colors hover:text-[#0D0D0F]"
        >
          <ArrowLeft className="h-4 w-4 shrink-0" strokeWidth={1.85} />
          <span>Leave</span>
        </button>

        <div className="min-w-0 shrink-0">
          <BrandLogo variant="header" className="text-[22px]" />
        </div>

        <div className="flex min-w-[60px] shrink-0 items-center justify-end gap-1.5 text-[11px] font-medium text-[#5D6068]">
          {!isHost && (
            <>
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${qualityColor(
                  selfQuality,
                  selfQuality !== 'reconnecting'
                )}`}
                aria-hidden="true"
              />
              <span className="truncate">
                {qualityLabel(selfQuality, selfQuality !== 'reconnecting')}
              </span>
            </>
          )}
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-md min-w-0 flex-1 flex-col gap-8 px-5 py-6">
        {/* Zero-Card Wi-Fi Pairing Section (Host) or Status (Friend) */}
        <section className="w-full min-w-0 max-w-full border-b border-[#E5E6EA] pb-6">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase">
              Same Wi-Fi room
            </p>
            <span className="font-mono text-[11px] font-medium tracking-[0.12em] text-[#8B8E96] tabular-nums">
              {room.roomCode}
            </span>
          </div>

          {isHost ? (
            <div className="mt-3 w-full min-w-0">
              {pairingStep === 'idle' && (
                <div className="space-y-3">
                  <button
                    type="button"
                    disabled={roomFull}
                    onClick={() => void startAddFriend()}
                    className="flex h-12 w-full max-w-full items-center justify-center gap-2 rounded-[6px] bg-[#0D0D0F] px-4 text-[14px] font-bold text-white transition-transform hover:bg-[#1E1E22] active:scale-[0.985] disabled:cursor-not-allowed disabled:bg-[#E5E6EA] disabled:text-[#8B8E96]"
                  >
                    <UserPlus className="h-4 w-4 shrink-0" strokeWidth={2} />
                    <span>
                      {roomFull
                        ? `Room Full (${MAX_PLAYERS}/${MAX_PLAYERS})`
                        : 'Add Friend (Wi-Fi)'}
                    </span>
                  </button>
                  <p className="break-words text-[12px] text-[#5D6068]">
                    Keep all phones on the same Wi-Fi. Keep this screen open while playing.
                  </p>
                </div>
              )}

              {pairingStep === 'camera-prompt' && (
                <div className="space-y-3 py-2 text-center">
                  <p className="text-[13px] text-[#5D6068]">
                    Allow camera briefly so phones can share a direct local Wi-Fi address.
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleAllowCameraAndShowQr()}
                    className="flex h-12 w-full max-w-full items-center justify-center gap-2 rounded-[6px] bg-[#0D0D0F] px-4 text-[14px] font-bold text-white transition-transform hover:bg-[#1E1E22] active:scale-[0.985]"
                  >
                    <Camera className="h-4 w-4 shrink-0" strokeWidth={2} />
                    <span>Allow Camera &amp; Show QR</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleCancelPairing}
                    className="min-h-[36px] text-[12px] font-medium text-[#5D6068] underline underline-offset-4"
                  >
                    Cancel
                  </button>
                </div>
              )}

              {pairingStep === 'generating' && (
                <div className="py-4 text-center">
                  <p className="text-[14px] font-semibold text-[#0D0D0F]">
                    Preparing Wi-Fi QR...
                  </p>
                  <p className="mt-1 text-[12px] text-[#5D6068]">
                    Gathering local Wi-Fi address. Hold on a second.
                  </p>
                </div>
              )}

              {pairingStep === 'show-offer' && (
                <div className="w-full min-w-0 space-y-4 pt-1 text-center">
                  <p className="text-[13px] font-semibold text-[#0D0D0F]">
                    1. Friend scans this QR
                  </p>

                  <img
                    src={qrDataUrl}
                    alt="Wi-Fi room QR"
                    className="mx-auto block h-auto w-full max-w-[280px] bg-white"
                  />

                  <button
                    type="button"
                    onClick={() => {
                      handlingScanRef.current = false;
                      setPairingStep('scan-answer');
                    }}
                    className="flex h-12 w-full max-w-full items-center justify-center gap-2 rounded-[6px] bg-[#0D0D0F] px-4 text-[14px] font-bold text-white transition-transform active:scale-[0.985]"
                  >
                    <Camera className="h-4 w-4 shrink-0" strokeWidth={2} />
                    <span>2. Scan Friend&apos;s Reply QR</span>
                  </button>

                  <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-1 text-[12px]">
                    <button
                      type="button"
                      onClick={() => void handleCopyOffer()}
                      className="min-h-[36px] font-semibold text-[#0D0D0F] underline underline-offset-4 transition-colors hover:text-[#C81E2B]"
                    >
                      {copiedOffer ? 'Copied' : 'Copy code'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPasteOpen((prev) => !prev)}
                      className="min-h-[36px] font-semibold text-[#0D0D0F] underline underline-offset-4 transition-colors hover:text-[#C81E2B]"
                    >
                      Paste reply code
                    </button>
                    <button
                      type="button"
                      onClick={handleCancelPairing}
                      className="min-h-[36px] font-medium text-[#5D6068] underline underline-offset-4"
                    >
                      Cancel
                    </button>
                  </div>

                  {pasteOpen && (
                    <form
                      onSubmit={handlePasteSubmit}
                      className="w-full min-w-0 space-y-2.5 border-t border-[#E5E6EA] pt-4 text-left"
                    >
                      <label
                        htmlFor="host-paste-reply"
                        className="block text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase"
                      >
                        Friend&apos;s reply code
                      </label>
                      <textarea
                        id="host-paste-reply"
                        rows={3}
                        value={pasteValue}
                        onChange={(e) => setPasteValue(e.target.value)}
                        placeholder="Paste FA1:... code"
                        className="w-full min-w-0 max-w-full rounded-none border-0 border-b border-[#C8CBD2] bg-transparent px-0 py-2 font-mono text-[12px] text-[#0D0D0F] placeholder:text-[#9A9DA6] focus:border-[#0D0D0F] focus:outline-none"
                      />
                      {pasteError && (
                        <p className="text-[12px] font-medium text-[#C81E2B]">
                          {pasteError}
                        </p>
                      )}
                      <button
                        type="submit"
                        className="h-11 w-full rounded-[6px] border border-[#0D0D0F] bg-transparent text-[13px] font-bold text-[#0D0D0F] transition-colors hover:bg-[#0D0D0F] hover:text-white"
                      >
                        Connect
                      </button>
                    </form>
                  )}
                </div>
              )}

              {pairingStep === 'connecting' && (
                <div className="space-y-2 py-5 text-center">
                  <p className="text-[15px] font-bold text-[#0D0D0F]">
                    Reply scanned — linking...
                  </p>
                  <p className="text-[12px] text-[#5D6068]">
                    Waiting for friend to join the lobby.
                  </p>
                </div>
              )}

              {pairingStep === 'error' && (
                <div className="space-y-4 pt-1">
                  <div className="space-y-1.5">
                    <p
                      className="w-full break-words text-[13px] font-medium leading-relaxed text-[#C81E2B]"
                      role="alert"
                    >
                      {pairingErrorMsg}
                    </p>
                    {pairingErrorDiag && (
                      <p className="w-full break-all font-mono text-[10px] leading-snug text-[#8B8E96]">
                        {pairingErrorDiag}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => void startAddFriend()}
                      className="h-11 flex-1 basis-[140px] rounded-[6px] bg-[#0D0D0F] px-4 text-[13px] font-bold text-white transition-transform active:scale-[0.985]"
                    >
                      Retry QR
                    </button>
                    {offerCode && (
                      <button
                        type="button"
                        onClick={() => void handleCopyOffer()}
                        className="h-11 shrink-0 px-2 text-[13px] font-semibold text-[#0D0D0F] underline underline-offset-4"
                      >
                        {copiedOffer ? 'Copied' : 'Copy code'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleCancelPairing}
                      className="h-11 shrink-0 px-2 text-[13px] font-medium text-[#5D6068] underline underline-offset-4"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <p className="mt-2 break-words text-[13px] text-[#5D6068]">
              Connected directly to host over Wi-Fi. Scan your shirt and tap Ready.
            </p>
          )}
        </section>

        {noticeMessage && (
          <p className="break-words text-sm font-medium text-[#C81E2B]" role="status">
            {noticeMessage}
          </p>
        )}

        {/* Borderless Hairline Player List */}
        <section className="w-full min-w-0 max-w-full">
          <div className="mb-2 flex items-center justify-between text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase">
            <span>Players</span>
            <span className="font-mono tabular-nums">
              {room.players.length}/{MAX_PLAYERS}
            </span>
          </div>

          <div className="divide-y divide-[#E5E6EA] border-t border-b border-[#E5E6EA]">
            {room.players.map((player) => {
              const isMe = player.id === selfId;
              const colourLabel = player.hsv
                ? describeColorName(player.hsv)
                : 'Unscanned';

              return (
                <div
                  key={player.id}
                  className="flex min-h-[56px] w-full min-w-0 items-center justify-between gap-3 py-3"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    {/* Tiny color swatch dot */}
                    <span
                      className={`h-3.5 w-3.5 shrink-0 rounded-full ${
                        player.colorHex
                          ? 'border border-black/15'
                          : 'border border-dashed border-[#8B8E96] bg-transparent'
                      }`}
                      style={
                        player.colorHex
                          ? { backgroundColor: player.colorHex }
                          : undefined
                      }
                      title={colourLabel}
                    />

                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center gap-1.5 text-[14px] font-semibold text-[#0D0D0F]">
                        <span className="truncate">{player.nickname}</span>
                        {isMe && (
                          <span className="shrink-0 text-[12px] font-normal text-[#5D6068]">
                            (you)
                          </span>
                        )}
                        {player.isHost && (
                          <span className="shrink-0 text-[11px] font-semibold tracking-[0.06em] text-[#5D6068] uppercase">
                            · Host
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[12px] text-[#5D6068]">
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${qualityColor(
                            player.quality,
                            player.connected
                          )}`}
                          aria-hidden="true"
                        />
                        <span className="truncate">
                          {qualityLabel(player.quality, player.connected)} · {colourLabel}
                        </span>
                      </div>
                    </div>
                  </div>

                  <span
                    className={`shrink-0 text-[11px] font-semibold tracking-[0.08em] uppercase ${
                      player.ready ? 'text-[#0D0D0F]' : 'text-[#8B8E96]'
                    }`}
                  >
                    {player.ready ? 'Ready' : 'Waiting'}
                  </span>
                </div>
              );
            })}
          </div>

          {/* Calibration Actions — sharp outline/solid */}
          <div className="mt-5 grid w-full min-w-0 grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => setScannerMode('scan')}
              className="flex min-h-[46px] min-w-0 items-center justify-center gap-1.5 rounded-[6px] bg-[#0D0D0F] px-3 text-[13px] font-bold text-white transition-transform hover:bg-[#1E1E22] active:scale-[0.985]"
            >
              <Camera className="h-4 w-4 shrink-0" strokeWidth={1.9} />
              <span className="truncate">
                {me?.colorHex ? 'Re-scan Shirt' : 'Scan Shirt'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setScannerMode('test')}
              className="flex min-h-[46px] min-w-0 items-center justify-center gap-1.5 rounded-[6px] border border-[#0D0D0F] bg-transparent px-3 text-[13px] font-semibold text-[#0D0D0F] transition-colors hover:bg-[#0D0D0F] hover:text-white"
            >
              <Crosshair className="h-4 w-4 shrink-0" strokeWidth={1.9} />
              <span className="truncate">Test Shot</span>
            </button>

            <button
              type="button"
              onClick={onToggleReady}
              className={`col-span-2 flex min-h-[44px] w-full items-center justify-center gap-2 rounded-[6px] border px-3 text-[13px] font-semibold transition-colors ${
                me?.ready
                  ? 'border-[#0D0D0F] bg-[#0D0D0F] text-white'
                  : 'border-[#C8CBD2] bg-transparent text-[#0D0D0F] hover:border-[#0D0D0F]'
              }`}
            >
              <Check className="h-4 w-4 shrink-0" strokeWidth={2.2} />
              <span>{me?.ready ? 'Ready' : "I'm Ready"}</span>
            </button>
          </div>
        </section>

        {/* Sleek Flat Hairline Match Setup */}
        <section className="w-full min-w-0 max-w-full border-t border-[#E5E6EA] pt-6">
          <p className="mb-3 text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase">
            Match setup
          </p>

          {isHost ? (
            <div className="divide-y divide-[#E5E6EA]">
              <div className="flex min-w-0 items-center justify-between gap-3 py-3.5">
                <span className="text-[13px] font-semibold text-[#0D0D0F]">
                  Health
                </span>
                <div className="flex items-center gap-2">
                  {HP_OPTIONS.map((hp) => (
                    <button
                      key={hp}
                      type="button"
                      onClick={() =>
                        onUpdateSettings({ ...room.settings, maxHp: hp })
                      }
                      className={`min-h-[34px] min-w-[38px] rounded-[4px] font-mono text-[12px] font-semibold tabular-nums transition-colors ${
                        room.settings.maxHp === hp
                          ? 'bg-[#0D0D0F] text-white'
                          : 'border-b border-transparent text-[#5D6068] hover:text-[#0D0D0F]'
                      }`}
                    >
                      {hp}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex min-w-0 items-center justify-between gap-3 py-3.5">
                <span className="text-[13px] font-semibold text-[#0D0D0F]">
                  Damage
                </span>
                <div className="flex items-center gap-1.5">
                  {DAMAGE_OPTIONS.map((dmg) => (
                    <button
                      key={dmg}
                      type="button"
                      onClick={() =>
                        onUpdateSettings({ ...room.settings, damagePerHit: dmg })
                      }
                      className={`min-h-[34px] min-w-[32px] rounded-[4px] font-mono text-[12px] font-semibold tabular-nums transition-colors ${
                        room.settings.damagePerHit === dmg
                          ? 'bg-[#0D0D0F] text-white'
                          : 'text-[#5D6068] hover:text-[#0D0D0F]'
                      }`}
                    >
                      {dmg}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex min-w-0 items-center justify-between gap-3 py-3.5">
                <span className="text-[13px] font-semibold text-[#0D0D0F]">
                  Duration
                </span>
                <div className="flex items-center gap-2">
                  {DURATION_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() =>
                        onUpdateSettings({
                          ...room.settings,
                          durationSec: opt.value,
                        })
                      }
                      className={`min-h-[34px] rounded-[4px] px-2 text-[12px] font-semibold transition-colors ${
                        room.settings.durationSec === opt.value
                          ? 'bg-[#0D0D0F] text-white'
                          : 'text-[#5D6068] hover:text-[#0D0D0F]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex min-w-0 items-center justify-between gap-3 py-3.5">
                <div className="min-w-0">
                  <p className="text-[13px] font-semibold text-[#0D0D0F]">
                    Respawn
                  </p>
                  <p className="text-[11px] text-[#5D6068]">
                    {room.settings.respawnEnabled ? '5s delay' : 'Elimination'}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-4 text-[12px] font-bold">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateSettings({
                        ...room.settings,
                        respawnEnabled: true,
                      })
                    }
                    className={`min-h-[36px] border-b-2 px-1 transition-colors ${
                      room.settings.respawnEnabled
                        ? 'border-[#0D0D0F] text-[#0D0D0F]'
                        : 'border-transparent text-[#8B8E96]'
                    }`}
                  >
                    On
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateSettings({
                        ...room.settings,
                        respawnEnabled: false,
                      })
                    }
                    className={`min-h-[36px] border-b-2 px-1 transition-colors ${
                      !room.settings.respawnEnabled
                        ? 'border-[#0D0D0F] text-[#0D0D0F]'
                        : 'border-transparent text-[#8B8E96]'
                    }`}
                  >
                    Off
                  </button>
                </div>
              </div>

              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-3.5">
                <span className="text-[13px] font-semibold text-[#0D0D0F]">
                  Matching
                </span>
                <div className="flex items-center gap-3 text-[12px] font-bold">
                  {STRICTNESS_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() =>
                        onUpdateSettings({
                          ...room.settings,
                          strictness: opt.value,
                        })
                      }
                      className={`min-h-[34px] border-b-2 px-0.5 transition-colors ${
                        room.settings.strictness === opt.value
                          ? 'border-[#0D0D0F] text-[#0D0D0F]'
                          : 'border-transparent text-[#8B8E96] hover:text-[#0D0D0F]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="w-full min-w-0 space-y-2.5 pt-5">
                <button
                  type="button"
                  disabled={!allColorsLocked}
                  onClick={() => onStartMatch(false)}
                  className="flex h-13 w-full max-w-full items-center justify-center gap-2 rounded-[6px] bg-[#0D0D0F] px-4 text-[15px] font-bold text-white transition-transform hover:bg-[#1E1E22] active:scale-[0.985] disabled:cursor-not-allowed disabled:bg-[#E5E6EA] disabled:text-[#8B8E96]"
                >
                  <Play className="h-4 w-4 shrink-0 fill-current" />
                  <span>Start Match</span>
                </button>

                {!allColorsLocked && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#5D6068]">
                    <span className="min-w-0 break-words">
                      {missingColorsCount}{' '}
                      {missingColorsCount === 1 ? 'player needs' : 'players need'}{' '}
                      to lock a shirt colour.
                    </span>
                    <button
                      type="button"
                      onClick={() => onStartMatch(true)}
                      className="shrink-0 font-semibold text-[#0D0D0F] underline underline-offset-4"
                    >
                      Start Anyway
                    </button>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="w-full min-w-0 space-y-4">
              <div className="divide-y divide-[#E5E6EA] border-t border-b border-[#E5E6EA] text-[13px]">
                <div className="flex justify-between gap-2 py-3">
                  <span className="text-[#5D6068]">Health</span>
                  <span className="font-mono font-semibold text-[#0D0D0F] tabular-nums">
                    {room.settings.maxHp}
                  </span>
                </div>
                <div className="flex justify-between gap-2 py-3">
                  <span className="text-[#5D6068]">Damage</span>
                  <span className="font-mono font-semibold text-[#0D0D0F] tabular-nums">
                    {room.settings.damagePerHit}
                  </span>
                </div>
                <div className="flex justify-between gap-2 py-3">
                  <span className="text-[#5D6068]">Duration</span>
                  <span className="font-semibold text-[#0D0D0F]">
                    {room.settings.durationSec === 0
                      ? 'Open'
                      : `${Math.round(room.settings.durationSec / 60)} min`}
                  </span>
                </div>
                <div className="flex justify-between gap-2 py-3">
                  <span className="text-[#5D6068]">Respawn</span>
                  <span className="font-semibold text-[#0D0D0F]">
                    {room.settings.respawnEnabled ? '5 seconds' : 'Off'}
                  </span>
                </div>
                <div className="flex justify-between gap-2 py-3">
                  <span className="text-[#5D6068]">Matching</span>
                  <span className="capitalize font-semibold text-[#0D0D0F]">
                    {room.settings.strictness}
                  </span>
                </div>
              </div>
              <p className="break-words text-[12px] leading-relaxed text-[#5D6068]">
                Waiting for the host to start the match. Scan your shirt and tap
                Ready when set.
              </p>
            </div>
          )}
        </section>
      </main>

      <footer className="mx-auto w-full max-w-md min-w-0 break-words px-5 pb-5 pt-4 text-center text-[11px] tracking-[0.04em] text-[#8B8E96]">
        Designed and developed by Anurag jadoun
      </footer>

      {pairingStep === 'scan-answer' && (
        <LanQrScanner
          title="Scan Friend's Reply QR"
          hint="Point camera at your friend's screen"
          acceptCode={isLanAnswerCode}
          onDecoded={(raw) => void handleAcceptAnswerCode(raw)}
          onCancel={() => setPairingStep('show-offer')}
          pastePlaceholder="Paste FA1:... reply code"
        />
      )}

      {scannerMode && (
        <ColorScanner
          mode={scannerMode}
          players={room.players}
          selfId={selfId}
          strictness={room.settings.strictness}
          initialColorHex={me?.colorHex ?? null}
          onSaveColor={onSaveColor}
          onClose={() => setScannerMode(null)}
        />
      )}
    </div>
  );
}
