export type LanSignalType = 'offer' | 'answer';

export interface DecodedLanSignal {
  type: LanSignalType;
  pairId: string;
  sdp: string;
}

interface CompactSignalPayload {
  t: 'o' | 'a';
  p: string;
  s: string;
}

const OFFER_DEFLATE_PREFIX = 'FL1:';
const ANSWER_DEFLATE_PREFIX = 'FA1:';
const OFFER_RAW_PREFIX = 'FL0:';
const ANSWER_RAW_PREFIX = 'FA0:';
const STREAM_TIMEOUT_MS = 1000;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = globalThis.setTimeout(() => {
      reject(new Error('stream-timeout'));
    }, timeoutMs);

    promise.then(
      (value) => {
        globalThis.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        globalThis.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(b64url: string): Uint8Array {
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + '='.repeat(padLen));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function hasDeflateRaw(): boolean {
  return (
    typeof CompressionStream === 'function' &&
    typeof DecompressionStream === 'function' &&
    typeof Blob === 'function' &&
    typeof Response === 'function'
  );
}

async function compressDeflateRaw(input: Uint8Array): Promise<Uint8Array> {
  const safeCopy = new Uint8Array(input.byteLength);
  safeCopy.set(input);
  const stream = new Blob([safeCopy])
    .stream()
    .pipeThrough(new CompressionStream('deflate-raw'));
  const buffer = await withTimeout(
    new Response(stream).arrayBuffer(),
    STREAM_TIMEOUT_MS
  );
  return new Uint8Array(buffer);
}

async function decompressDeflateRaw(input: Uint8Array): Promise<Uint8Array> {
  const safeCopy = new Uint8Array(input.byteLength);
  safeCopy.set(input);
  const stream = new Blob([safeCopy])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'));
  const buffer = await withTimeout(
    new Response(stream).arrayBuffer(),
    STREAM_TIMEOUT_MS
  );
  return new Uint8Array(buffer);
}

export function isLanOfferCode(raw: string): boolean {
  const cleaned = raw.replace(/\s+/g, '');
  return (
    cleaned.startsWith(OFFER_DEFLATE_PREFIX) ||
    cleaned.startsWith(OFFER_RAW_PREFIX)
  );
}

export function isLanAnswerCode(raw: string): boolean {
  const cleaned = raw.replace(/\s+/g, '');
  return (
    cleaned.startsWith(ANSWER_DEFLATE_PREFIX) ||
    cleaned.startsWith(ANSWER_RAW_PREFIX)
  );
}

export async function encodeLanCode(
  type: LanSignalType,
  pairId: string,
  sdp: string
): Promise<string> {
  const cleanPairId = pairId.trim().toUpperCase().slice(0, 8);
  const payload: CompactSignalPayload = {
    t: type === 'offer' ? 'o' : 'a',
    p: cleanPairId,
    // Preserve full unmodified SDP
    s: sdp,
  };
  const jsonBytes = new TextEncoder().encode(JSON.stringify(payload));

  if (hasDeflateRaw()) {
    try {
      const compressed = await compressDeflateRaw(jsonBytes);
      if (compressed.byteLength > 0) {
        const prefix =
          type === 'offer' ? OFFER_DEFLATE_PREFIX : ANSWER_DEFLATE_PREFIX;
        return `${prefix}${bytesToBase64Url(compressed)}`;
      }
    } catch {
      // Fall back cleanly to UTF-8 URL-safe base64 if deflate-raw fails or times out
    }
  }

  const prefix = type === 'offer' ? OFFER_RAW_PREFIX : ANSWER_RAW_PREFIX;
  return `${prefix}${bytesToBase64Url(jsonBytes)}`;
}

export async function decodeLanCode(
  raw: string
): Promise<DecodedLanSignal | null> {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/\s+/g, '');

  let isCompressed = false;
  let expectedType: LanSignalType | null = null;
  let body = '';

  if (cleaned.startsWith(OFFER_DEFLATE_PREFIX)) {
    isCompressed = true;
    expectedType = 'offer';
    body = cleaned.slice(OFFER_DEFLATE_PREFIX.length);
  } else if (cleaned.startsWith(ANSWER_DEFLATE_PREFIX)) {
    isCompressed = true;
    expectedType = 'answer';
    body = cleaned.slice(ANSWER_DEFLATE_PREFIX.length);
  } else if (cleaned.startsWith(OFFER_RAW_PREFIX)) {
    isCompressed = false;
    expectedType = 'offer';
    body = cleaned.slice(OFFER_RAW_PREFIX.length);
  } else if (cleaned.startsWith(ANSWER_RAW_PREFIX)) {
    isCompressed = false;
    expectedType = 'answer';
    body = cleaned.slice(ANSWER_RAW_PREFIX.length);
  } else {
    return null;
  }

  if (body.length < 16) return null;

  try {
    const rawBytes = base64UrlToBytes(body);
    let jsonBytes: Uint8Array;

    if (isCompressed) {
      if (!hasDeflateRaw()) return null;
      jsonBytes = await decompressDeflateRaw(rawBytes);
    } else {
      jsonBytes = rawBytes;
    }

    const parsed = JSON.parse(
      new TextDecoder().decode(jsonBytes)
    ) as Partial<CompactSignalPayload>;

    if (
      !parsed ||
      typeof parsed.s !== 'string' ||
      parsed.s.length < 20 ||
      typeof parsed.p !== 'string' ||
      parsed.p.trim().length < 2 ||
      (parsed.t !== 'o' && parsed.t !== 'a')
    ) {
      return null;
    }

    const decodedType: LanSignalType = parsed.t === 'o' ? 'offer' : 'answer';
    if (decodedType !== expectedType) return null;

    return {
      type: decodedType,
      pairId: parsed.p.trim().toUpperCase(),
      sdp: parsed.s,
    };
  } catch {
    return null;
  }
}
