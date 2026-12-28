/**
 * LAZ (LASzip) decompression, written from the LASzip format
 * specification (U7-3 S1, #508). The brief fixes the default:
 * the LAZ expander is home-grown, no external component is
 * introduced (an external component would be a 司令塔 gate).
 *
 * The implementation follows the published LASzip reference
 * design (LASzip 3.x, Apache-2.0 — the format's own reference
 * implementation): the adaptive arithmetic coder after
 * Amir Said's FastAC, the integer compressor, the per-item
 * readers for POINT10 / GPSTIME11 / RGB12 / WAVEPACKET13 /
 * BYTE (versions 1 and 2) and the layered LAS 1.4 readers
 * for POINT14 / RGB14 / RGBNIR14 / WAVEPACKET14 / BYTE14
 * (version 3), plus the chunk table. The code here is an
 * original TypeScript implementation written against that
 * specification; the verification is empirical — decoded
 * output is compared point-for-point against the matching
 * uncompressed LAS files (see the unit's dedicated test).
 *
 * Output is columnar (LasPointColumns) so the LAS reader in
 * lib/pointCloudIngest.ts and this decoder feed one mapper.
 */


/** Raised for any structural failure while decoding. The
 *  ingest layer turns it into an 'invalid' / 'unsupported'
 *  report; it never escapes as an uncaught exception. */
export class LazDecodeError extends Error {}

/** Columnar decoded LAS points. Positions are already
 *  scale/offset applied (float64). Optional columns are
 *  present only when the point format carries them. */
export interface LasPointColumns {
  count: number;
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  intensity?: Float64Array;
  returnNumber?: Float64Array;
  numberOfReturns?: Float64Array;
  scanDirectionFlag?: Float64Array;
  edgeOfFlightLine?: Float64Array;
  classification?: Float64Array;
  /** Scan angle in degrees. */
  scanAngle?: Float64Array;
  userData?: Float64Array;
  pointSourceId?: Float64Array;
  gpsTime?: Float64Array;
  color?: Float64Array;
  nir?: Float64Array;
  wavepacket?: {
    index: Float64Array;
    offset: Float64Array;
    packetSize: Float64Array;
    returnPoint: Float64Array;
    x: Float64Array;
    y: Float64Array;
    z: Float64Array;
  };
  /** Extra Bytes (or undecoded trailing bytes), row-major
   *  count * components per attribute. */
  extraAttributes: { name: string; components: number; values: Float64Array }[];
}

/** One Extra Bytes attribute description (LASF_Spec VLR
 *  record 4), parsed by the ingest layer and handed here. */
export interface LasExtraAttributeSpec {
  name: string;
  /** LAS data type code 0..30 (0 = undocumented). */
  dataType: number;
  /** Byte size of ONE point's value for this attribute. */
  byteSize: number;
  components: number;
  /** Per-component scale / offset / nodata as declared in
   *  the VLR (raw values; 0 means "not declared" for scale). */
  scale: [number, number, number];
  offset: [number, number, number];
  noData: [number, number, number];
}

/** What the decoder needs to know about the point records. */
export interface LazPointLayout {
  pointFormat: number;
  recordLength: number;
  pointCount: number;
  scale: [number, number, number];
  offset: [number, number, number];
  extraAttributes: LasExtraAttributeSpec[];
}

// ---------------------------------------------------------------------------
// Byte source
// ---------------------------------------------------------------------------

class ByteReader {
  pos = 0;
  constructor(readonly bytes: Uint8Array, readonly start = 0, readonly end = bytes.length) {
    this.pos = start;
  }
  getByte(): number {
    if (this.pos >= this.end) throw new LazDecodeError('LAZ stream ended early');
    return this.bytes[this.pos++];
  }
  readRaw(n: number): Uint8Array {
    if (this.pos + n > this.end) throw new LazDecodeError('LAZ stream ended early');
    const out = this.bytes.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  u32le(): number {
    const b = this.readRaw(4);
    return (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
  }
  i64le(): bigint {
    const b = this.readRaw(8);
    let v = 0n;
    for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(b[i]);
    if (v >= (1n << 63n)) v -= (1n << 64n);
    return v;
  }
  seek(pos: number): void {
    this.pos = pos;
  }
}

// ---------------------------------------------------------------------------
// Arithmetic coder (FastAC adaptive form, LASzip flavour)
// ---------------------------------------------------------------------------

const AC_MIN_LENGTH = 0x01000000;
const AC_MAX_LENGTH = 0xffffffff;
const BM_LENGTH_SHIFT = 13;
const BM_MAX_COUNT = 1 << BM_LENGTH_SHIFT;
const DM_LENGTH_SHIFT = 15;
const DM_MAX_COUNT = 1 << DM_LENGTH_SHIFT;

class BitModel {
  bit0Count = 1;
  bitCount = 2;
  bit0Prob = 1 << (BM_LENGTH_SHIFT - 1);
  updateCycle = 4;
  bitsUntilUpdate = 4;
  init(): void {
    this.bit0Count = 1;
    this.bitCount = 2;
    this.bit0Prob = 1 << (BM_LENGTH_SHIFT - 1);
    this.updateCycle = 4;
    this.bitsUntilUpdate = 4;
  }
  update(): void {
    if ((this.bitCount += this.updateCycle) > BM_MAX_COUNT) {
      this.bitCount = (this.bitCount + 1) >> 1;
      this.bit0Count = (this.bit0Count + 1) >> 1;
      if (this.bit0Count === this.bitCount) ++this.bitCount;
    }
    const scale = Math.floor(0x80000000 / this.bitCount);
    this.bit0Prob = Math.floor((this.bit0Count * scale) / (1 << (31 - BM_LENGTH_SHIFT)));
    this.updateCycle = (5 * this.updateCycle) >> 2;
    if (this.updateCycle > 64) this.updateCycle = 64;
    this.bitsUntilUpdate = this.updateCycle;
  }
}

class SymbolModel {
  readonly symbolCountArr: Uint32Array;
  readonly distribution: Uint32Array;
  totalCount = 0;
  updateCycle = 0;
  symbolsUntilUpdate = 0;
  constructor(readonly symbols: number) {
    this.symbolCountArr = new Uint32Array(symbols);
    this.distribution = new Uint32Array(symbols);
  }
  init(): void {
    this.totalCount = 0;
    this.updateCycle = this.symbols;
    this.symbolCountArr.fill(1);
    this.update();
    this.symbolsUntilUpdate = this.updateCycle = (this.symbols + 6) >> 1;
  }
  update(): void {
    if ((this.totalCount += this.updateCycle) > DM_MAX_COUNT) {
      this.totalCount = 0;
      for (let n = 0; n < this.symbols; n++) {
        this.totalCount += (this.symbolCountArr[n] = (this.symbolCountArr[n] + 1) >> 1);
      }
    }
    const scale = Math.floor(0x80000000 / this.totalCount);
    let sum = 0;
    for (let k = 0; k < this.symbols; k++) {
      this.distribution[k] = Math.floor((scale * sum) / (1 << (31 - DM_LENGTH_SHIFT)));
      sum += this.symbolCountArr[k];
    }
    this.updateCycle = (5 * this.updateCycle) >> 2;
    const maxCycle = (this.symbols + 6) << 3;
    if (this.updateCycle > maxCycle) this.updateCycle = maxCycle;
    this.symbolsUntilUpdate = this.updateCycle;
  }
}

class ArithmeticDecoder {
  value = 0;
  length = 0;
  src: ByteReader | null = null;
  init(src: ByteReader, reallyInit = true): void {
    this.src = src;
    this.length = AC_MAX_LENGTH;
    if (reallyInit) {
      this.value = src.getByte() << 24;
      this.value |= src.getByte() << 16;
      this.value |= src.getByte() << 8;
      this.value |= src.getByte();
      this.value >>>= 0;
    }
  }
  private renorm(): void {
    const src = this.src;
    if (!src) throw new LazDecodeError('arithmetic decoder not initialised');
    do {
      this.value = ((this.value << 8) | src.getByte()) >>> 0;
    } while ((this.length = (this.length << 8) >>> 0) < AC_MIN_LENGTH);
  }
  decodeBit(m: BitModel): number {
    const x = m.bit0Prob * (this.length >>> BM_LENGTH_SHIFT);
    const sym = this.value >= x ? 1 : 0;
    if (sym === 0) {
      this.length = x;
      ++m.bit0Count;
    } else {
      this.value -= x;
      this.length -= x;
    }
    if (this.length < AC_MIN_LENGTH) this.renorm();
    if (--m.bitsUntilUpdate === 0) m.update();
    return sym;
  }
  decodeSymbol(m: SymbolModel): number {
    // Bisection form (the reference's table form computes the
    // identical symbol and interval update).
    let y = this.length;
    this.length >>>= DM_LENGTH_SHIFT;
    const len = this.length;
    let x = 0;
    let sym = 0;
    let n = m.symbols;
    let k = n >> 1;
    do {
      const z = len * m.distribution[k];
      if (z > this.value) {
        n = k;
        y = z;
      } else {
        sym = k;
        x = z;
      }
    } while ((k = (sym + n) >> 1) !== sym);
    this.value -= x;
    this.length = y - x;
    if (this.length < AC_MIN_LENGTH) this.renorm();
    ++m.symbolCountArr[sym];
    if (--m.symbolsUntilUpdate === 0) m.update();
    return sym;
  }
  readBit(): number {
    this.length = Math.floor(this.length / 2);
    const sym = Math.floor(this.value / this.length);
    this.value -= this.length * sym;
    if (this.length < AC_MIN_LENGTH) this.renorm();
    if (sym >= 2) throw new LazDecodeError('arithmetic readBit out of range');
    return sym;
  }
  readBits(bits: number): number {
    if (bits > 19) {
      const tmp = this.readShort();
      const rest = this.readBits(bits - 16);
      return rest * 65536 + tmp;
    }
    this.length = Math.floor(this.length / 2 ** bits);
    const sym = Math.floor(this.value / this.length);
    this.value -= this.length * sym;
    if (this.length < AC_MIN_LENGTH) this.renorm();
    if (sym >= 2 ** bits) throw new LazDecodeError('arithmetic readBits out of range');
    return sym;
  }
  readByte(): number {
    this.length = Math.floor(this.length / 256);
    const sym = Math.floor(this.value / this.length);
    this.value -= this.length * sym;
    if (this.length < AC_MIN_LENGTH) this.renorm();
    if (sym >= 256) throw new LazDecodeError('arithmetic readByte out of range');
    return sym;
  }
  readShort(): number {
    this.length = Math.floor(this.length / 65536);
    const sym = Math.floor(this.value / this.length);
    this.value -= this.length * sym;
    if (this.length < AC_MIN_LENGTH) this.renorm();
    if (sym >= 65536) throw new LazDecodeError('arithmetic readShort out of range');
    return sym;
  }
  readInt(): number {
    const lower = this.readShort();
    const upper = this.readShort();
    return upper * 65536 + lower;
  }
  readInt64(): bigint {
    const lower = BigInt(this.readInt());
    const upper = BigInt(this.readInt());
    return (upper << 32n) | lower;
  }
}

// ---------------------------------------------------------------------------
// Integer compressor
// ---------------------------------------------------------------------------

class IntegerCompressor {
  private readonly corrBits: number;
  private readonly corrRange: number;
  private readonly corrMin: number;
  private readonly corrMax: number;
  private mBits: SymbolModel[] | null = null;
  private mCorrector: (BitModel | SymbolModel)[] | null = null;
  k = 0;
  constructor(
    private readonly dec: ArithmeticDecoder,
    bits: number,
    private readonly contexts = 1,
    private readonly bitsHigh = 8,
    range = 0,
  ) {
    if (range) {
      let cb = 0;
      let r = range;
      this.corrRange = range;
      while (r) {
        r >>= 1;
        cb++;
      }
      if (this.corrRange === 2 ** (cb - 1)) cb--;
      this.corrBits = cb;
      this.corrMin = -(this.corrRange / 2);
      this.corrMax = this.corrMin + this.corrRange - 1;
    } else if (bits && bits < 32) {
      this.corrBits = bits;
      this.corrRange = 2 ** bits;
      this.corrMin = -(this.corrRange / 2);
      this.corrMax = this.corrMin + this.corrRange - 1;
    } else {
      this.corrBits = 32;
      this.corrRange = 0;
      this.corrMin = -2147483648;
      this.corrMax = 2147483647;
    }
    void this.corrMax;
  }
  initDecompressor(): void {
    if (!this.mBits) {
      this.mBits = [];
      for (let i = 0; i < this.contexts; i++) this.mBits.push(new SymbolModel(this.corrBits + 1));
      this.mCorrector = [new BitModel()];
      for (let i = 1; i <= this.corrBits; i++) {
        this.mCorrector.push(new SymbolModel(i <= this.bitsHigh ? 2 ** i : 2 ** this.bitsHigh));
      }
    }
    for (const m of this.mBits) m.init();
    (this.mCorrector![0] as BitModel).init();
    for (let i = 1; i <= this.corrBits; i++) (this.mCorrector![i] as SymbolModel).init();
  }
  private readCorrector(mBits: SymbolModel): number {
    const dec = this.dec;
    const k = (this.k = dec.decodeSymbol(mBits));
    let c: number;
    if (k) {
      if (k < 32) {
        if (k <= this.bitsHigh) {
          c = dec.decodeSymbol(this.mCorrector![k] as SymbolModel);
        } else {
          const k1 = k - this.bitsHigh;
          const hi = dec.decodeSymbol(this.mCorrector![k] as SymbolModel);
          const c1 = dec.readBits(k1);
          c = hi * 2 ** k1 + c1;
        }
        if (c >= 2 ** (k - 1)) c += 1;
        else c -= 2 ** k - 1;
      } else {
        c = this.corrMin;
      }
    } else {
      c = dec.decodeBit(this.mCorrector![0] as BitModel);
    }
    return c;
  }
  decompress(pred: number, context = 0): number {
    let real = pred + this.readCorrector(this.mBits![context]);
    if (real < 0) real += this.corrRange;
    else if (real >= this.corrRange) real -= this.corrRange;
    // Keep the result an int32 like the reference (the wrap
    // above already bounds it when corrRange > 0; for the
    // 32-bit case the reference's I32 addition wraps).
    return real | 0;
  }
  getK(): number {
    return this.k;
  }
}

// ---------------------------------------------------------------------------
// Streaming median of 5 (LASzip common)
// ---------------------------------------------------------------------------

class StreamingMedian5 {
  private values = [0, 0, 0, 0, 0];
  private high = true;
  init(): void {
    this.values = [0, 0, 0, 0, 0];
    this.high = true;
  }
  add(v: number): void {
    const values = this.values;
    if (this.high) {
      if (v < values[2]) {
        values[4] = values[3];
        values[3] = values[2];
        if (v < values[0]) {
          values[2] = values[1];
          values[1] = values[0];
          values[0] = v;
        } else if (v < values[1]) {
          values[2] = values[1];
          values[1] = v;
        } else {
          values[2] = v;
        }
      } else {
        if (v < values[3]) {
          values[4] = values[3];
          values[3] = v;
        } else {
          values[4] = v;
        }
        this.high = false;
      }
    } else {
      if (values[2] < v) {
        values[0] = values[1];
        values[1] = values[2];
        if (values[4] < v) {
          values[2] = values[3];
          values[3] = values[4];
          values[4] = v;
        } else if (values[3] < v) {
          values[2] = values[3];
          values[3] = v;
        } else {
          values[2] = v;
        }
      } else {
        if (values[1] < v) {
          values[0] = values[1];
          values[1] = v;
        } else {
          values[0] = v;
        }
        this.high = true;
      }
    }
  }
  get(): number {
    return this.values[2];
  }
}

const NUMBER_RETURN_MAP: readonly (readonly number[])[] = [
  [15, 14, 13, 12, 11, 10, 9, 8],
  [14, 0, 1, 3, 6, 10, 10, 9],
  [13, 1, 2, 4, 7, 11, 11, 10],
  [12, 3, 4, 5, 8, 12, 12, 11],
  [11, 6, 7, 8, 9, 13, 13, 12],
  [10, 10, 11, 12, 13, 14, 14, 13],
  [9, 10, 11, 12, 13, 14, 15, 14],
  [8, 9, 10, 11, 12, 13, 14, 15],
];
const NUMBER_RETURN_LEVEL: readonly (readonly number[])[] = [
  [0, 1, 2, 3, 4, 5, 6, 7],
  [1, 0, 1, 2, 3, 4, 5, 6],
  [2, 1, 0, 1, 2, 3, 4, 5],
  [3, 2, 1, 0, 1, 2, 3, 4],
  [4, 3, 2, 1, 0, 1, 2, 3],
  [5, 4, 3, 2, 1, 0, 1, 2],
  [6, 5, 4, 3, 2, 1, 0, 1],
  [7, 6, 5, 4, 3, 2, 1, 0],
];
const NUMBER_RETURN_MAP_6CTX: readonly (readonly number[])[] = [
  [0, 1, 2, 3, 4, 5, 3, 4, 4, 5, 5, 5, 5, 5, 5, 5],
  [1, 0, 1, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3],
  [2, 1, 2, 4, 4, 4, 4, 4, 4, 4, 3, 3, 3, 3, 3, 3],
  [3, 3, 4, 5, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4],
  [4, 3, 4, 4, 5, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4],
  [5, 3, 4, 4, 4, 5, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4],
  [3, 3, 4, 4, 4, 4, 5, 4, 4, 4, 4, 4, 4, 4, 4, 4],
  [4, 3, 4, 4, 4, 4, 4, 5, 4, 4, 4, 4, 4, 4, 4, 4],
  [4, 3, 4, 4, 4, 4, 4, 4, 5, 4, 4, 4, 4, 4, 4, 4],
  [5, 3, 4, 4, 4, 4, 4, 4, 4, 5, 4, 4, 4, 4, 4, 4],
  [5, 3, 4, 4, 4, 4, 4, 4, 4, 4, 5, 4, 4, 4, 4, 4],
  [5, 3, 3, 4, 4, 4, 4, 4, 4, 4, 4, 5, 5, 4, 4, 4],
  [5, 3, 3, 4, 4, 4, 4, 4, 4, 4, 4, 5, 5, 5, 4, 4],
  [5, 3, 3, 4, 4, 4, 4, 4, 4, 4, 4, 4, 5, 5, 5, 4],
  [5, 3, 3, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 5, 5, 5],
  [5, 3, 3, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 5, 5],
];
const NUMBER_RETURN_LEVEL_8CTX: readonly (readonly number[])[] = [
  [0, 1, 2, 3, 4, 5, 6, 7, 7, 7, 7, 7, 7, 7, 7, 7],
  [1, 0, 1, 2, 3, 4, 5, 6, 7, 7, 7, 7, 7, 7, 7, 7],
  [2, 1, 0, 1, 2, 3, 4, 5, 6, 7, 7, 7, 7, 7, 7, 7],
  [3, 2, 1, 0, 1, 2, 3, 4, 5, 6, 7, 7, 7, 7, 7, 7],
  [4, 3, 2, 1, 0, 1, 2, 3, 4, 5, 6, 7, 7, 7, 7, 7],
  [5, 4, 3, 2, 1, 0, 1, 2, 3, 4, 5, 6, 7, 7, 7, 7],
  [6, 5, 4, 3, 2, 1, 0, 1, 2, 3, 4, 5, 6, 7, 7, 7],
  [7, 6, 5, 4, 3, 2, 1, 0, 1, 2, 3, 4, 5, 6, 7, 7],
  [7, 7, 6, 5, 4, 3, 2, 1, 0, 1, 2, 3, 4, 5, 6, 7],
  [7, 7, 7, 6, 5, 4, 3, 2, 1, 0, 1, 2, 3, 4, 5, 6],
  [7, 7, 7, 7, 6, 5, 4, 3, 2, 1, 0, 1, 2, 3, 4, 5],
  [7, 7, 7, 7, 7, 6, 5, 4, 3, 2, 1, 0, 1, 2, 3, 4],
  [7, 7, 7, 7, 7, 7, 6, 5, 4, 3, 2, 1, 0, 1, 2, 3],
  [7, 7, 7, 7, 7, 7, 7, 6, 5, 4, 3, 2, 1, 0, 1, 2],
  [7, 7, 7, 7, 7, 7, 7, 7, 6, 5, 4, 3, 2, 1, 0, 1],
  [7, 7, 7, 7, 7, 7, 7, 7, 7, 6, 5, 4, 3, 2, 1, 0],
];

function u8Fold(n: number): number {
  return n < 0 ? n + 256 : n > 255 ? n - 256 : n;
}
function u8Clamp(n: number): number {
  return n <= 0 ? 0 : n >= 255 ? 255 : n;
}
function zeroBit0(n: number): number {
  return n & ~1;
}

const f64Scratch = new DataView(new ArrayBuffer(8));
function bitsToF64(bits: bigint): number {
  f64Scratch.setBigUint64(0, BigInt.asUintN(64, bits), true);
  return f64Scratch.getFloat64(0, true);
}

// ---------------------------------------------------------------------------
// Item readers (non-layered): POINT10 / GPSTIME11 / RGB12 /
// WAVEPACKET13 / BYTE, versions 1 and 2
// ---------------------------------------------------------------------------

interface ItemReader {
  readonly size: number;
  init(raw: Uint8Array): void;
  readNext(): void;
  emit(cols: LasPointColumns, i: number, layout: LazPointLayout): void;
}

function allocF64(n: number): Float64Array {
  return new Float64Array(n);
}

class Point10ReaderV2 implements ItemReader {
  readonly size = 20;
  // state (the "last item")
  X = 0; Y = 0; Z = 0;
  intensity = 0;
  byte14 = 0;
  classification = 0;
  scanAngleRank = 0;
  userData = 0;
  pointSourceId = 0;
  private readonly mChangedValues = new SymbolModel(64);
  private readonly icIntensity: IntegerCompressor;
  private readonly mScanAngleRank = [new SymbolModel(256), new SymbolModel(256)];
  private readonly icPointSourceId: IntegerCompressor;
  private readonly mBitByte: (SymbolModel | null)[] = new Array(256).fill(null);
  private readonly mClassification: (SymbolModel | null)[] = new Array(256).fill(null);
  private readonly mUserData: (SymbolModel | null)[] = new Array(256).fill(null);
  private readonly icDx: IntegerCompressor;
  private readonly icDy: IntegerCompressor;
  private readonly icZ: IntegerCompressor;
  private readonly lastXDiffMedian5: StreamingMedian5[] = [];
  private readonly lastYDiffMedian5: StreamingMedian5[] = [];
  private readonly lastIntensity = new Float64Array(16);
  private readonly lastHeight = new Float64Array(8);
  constructor(private readonly dec: ArithmeticDecoder) {
    this.icIntensity = new IntegerCompressor(dec, 16, 4);
    this.icPointSourceId = new IntegerCompressor(dec, 16);
    this.icDx = new IntegerCompressor(dec, 32, 2);
    this.icDy = new IntegerCompressor(dec, 32, 22);
    this.icZ = new IntegerCompressor(dec, 32, 20);
    for (let i = 0; i < 16; i++) {
      this.lastXDiffMedian5.push(new StreamingMedian5());
      this.lastYDiffMedian5.push(new StreamingMedian5());
    }
  }
  init(raw: Uint8Array): void {
    for (let i = 0; i < 16; i++) {
      this.lastXDiffMedian5[i].init();
      this.lastYDiffMedian5[i].init();
      this.lastIntensity[i] = 0;
      if (i < 8) this.lastHeight[i] = 0;
    }
    this.mChangedValues.init();
    this.icIntensity.initDecompressor();
    this.mScanAngleRank[0].init();
    this.mScanAngleRank[1].init();
    this.icPointSourceId.initDecompressor();
    for (let i = 0; i < 256; i++) {
      this.mBitByte[i]?.init();
      this.mClassification[i]?.init();
      this.mUserData[i]?.init();
    }
    this.icDx.initDecompressor();
    this.icDy.initDecompressor();
    this.icZ.initDecompressor();
    this.setFromRaw(raw);
    // the reference zeroes the intensity of the initial item
    this.intensity = 0;
  }
  private setFromRaw(raw: Uint8Array): void {
    const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    this.X = v.getInt32(0, true);
    this.Y = v.getInt32(4, true);
    this.Z = v.getInt32(8, true);
    this.intensity = v.getUint16(12, true);
    this.byte14 = raw[14];
    this.classification = raw[15];
    this.scanAngleRank = v.getInt8(16);
    this.userData = raw[17];
    this.pointSourceId = v.getUint16(18, true);
  }
  readNext(): void {
    const dec = this.dec;
    const changedValues = dec.decodeSymbol(this.mChangedValues);
    let r: number, n: number, m: number, l: number;
    if (changedValues) {
      if (changedValues & 32) {
        let model = this.mBitByte[this.byte14];
        if (!model) {
          model = new SymbolModel(256);
          model.init();
          this.mBitByte[this.byte14] = model;
        }
        this.byte14 = dec.decodeSymbol(model);
      }
      r = this.byte14 & 7;
      n = (this.byte14 >> 3) & 7;
      m = NUMBER_RETURN_MAP[n][r];
      l = NUMBER_RETURN_LEVEL[n][r];
      if (changedValues & 16) {
        this.intensity = this.icIntensity.decompress(this.lastIntensity[m], m < 3 ? m : 3) & 0xffff;
        this.lastIntensity[m] = this.intensity;
      } else {
        this.intensity = this.lastIntensity[m];
      }
      if (changedValues & 8) {
        let model = this.mClassification[this.classification];
        if (!model) {
          model = new SymbolModel(256);
          model.init();
          this.mClassification[this.classification] = model;
        }
        this.classification = dec.decodeSymbol(model);
      }
      if (changedValues & 4) {
        const scanDirectionFlag = (this.byte14 >> 6) & 1;
        const val = dec.decodeSymbol(this.mScanAngleRank[scanDirectionFlag]);
        // the reference folds the sum with the previous BYTE
        // value, then reinterprets it as int8
        this.scanAngleRank = (u8Fold(val + (this.scanAngleRank & 0xff)) << 24) >> 24;
      }
      if (changedValues & 2) {
        let model = this.mUserData[this.userData];
        if (!model) {
          model = new SymbolModel(256);
          model.init();
          this.mUserData[this.userData] = model;
        }
        this.userData = dec.decodeSymbol(model);
      }
      if (changedValues & 1) {
        this.pointSourceId = this.icPointSourceId.decompress(this.pointSourceId) & 0xffff;
      }
    } else {
      r = this.byte14 & 7;
      n = (this.byte14 >> 3) & 7;
      m = NUMBER_RETURN_MAP[n][r];
      l = NUMBER_RETURN_LEVEL[n][r];
    }
    // x
    let median = this.lastXDiffMedian5[m].get();
    let diff = this.icDx.decompress(median, n === 1 ? 1 : 0);
    this.X = (this.X + diff) | 0;
    this.lastXDiffMedian5[m].add(diff);
    // y
    median = this.lastYDiffMedian5[m].get();
    const kBits = this.icDx.getK();
    diff = this.icDy.decompress(median, (n === 1 ? 1 : 0) + (kBits < 20 ? zeroBit0(kBits) : 20));
    this.Y = (this.Y + diff) | 0;
    this.lastYDiffMedian5[m].add(diff);
    // z
    const kBitsZ = Math.floor((this.icDx.getK() + this.icDy.getK()) / 2);
    this.Z = this.icZ.decompress(this.lastHeight[l], (n === 1 ? 1 : 0) + (kBitsZ < 18 ? zeroBit0(kBitsZ) : 18));
    this.lastHeight[l] = this.Z;
  }
  emit(cols: LasPointColumns, i: number, layout: LazPointLayout): void {
    cols.x[i] = this.X * layout.scale[0] + layout.offset[0];
    cols.y[i] = this.Y * layout.scale[1] + layout.offset[1];
    cols.z[i] = this.Z * layout.scale[2] + layout.offset[2];
    cols.intensity![i] = this.intensity;
    cols.returnNumber![i] = this.byte14 & 7;
    cols.numberOfReturns![i] = (this.byte14 >> 3) & 7;
    cols.scanDirectionFlag![i] = (this.byte14 >> 6) & 1;
    cols.edgeOfFlightLine![i] = (this.byte14 >> 7) & 1;
    cols.classification![i] = this.classification & 31;
    cols.scanAngle![i] = this.scanAngleRank;
    cols.userData![i] = this.userData;
    cols.pointSourceId![i] = this.pointSourceId;
  }
}

class Point10ReaderV1 implements ItemReader {
  readonly size = 20;
  X = 0; Y = 0; Z = 0;
  intensity = 0;
  byte14 = 0;
  classification = 0;
  scanAngleRank = 0;
  userData = 0;
  pointSourceId = 0;
  private readonly icDx: IntegerCompressor;
  private readonly icDy: IntegerCompressor;
  private readonly icZ: IntegerCompressor;
  private readonly icIntensity: IntegerCompressor;
  private readonly icScanAngleRank: IntegerCompressor;
  private readonly icPointSourceId: IntegerCompressor;
  private readonly mChangedValues = new SymbolModel(64);
  private readonly mBitByte: (SymbolModel | null)[] = new Array(256).fill(null);
  private readonly mClassification: (SymbolModel | null)[] = new Array(256).fill(null);
  private readonly mUserData: (SymbolModel | null)[] = new Array(256).fill(null);
  private readonly lastXDiff = [0, 0, 0];
  private readonly lastYDiff = [0, 0, 0];
  private lastIncr = 0;
  constructor(private readonly dec: ArithmeticDecoder) {
    this.icDx = new IntegerCompressor(dec, 32);
    this.icDy = new IntegerCompressor(dec, 32, 20);
    this.icZ = new IntegerCompressor(dec, 32, 20);
    this.icIntensity = new IntegerCompressor(dec, 16);
    this.icScanAngleRank = new IntegerCompressor(dec, 8, 2);
    this.icPointSourceId = new IntegerCompressor(dec, 16);
  }
  init(raw: Uint8Array): void {
    this.lastXDiff.fill(0);
    this.lastYDiff.fill(0);
    this.lastIncr = 0;
    this.icDx.initDecompressor();
    this.icDy.initDecompressor();
    this.icZ.initDecompressor();
    this.icIntensity.initDecompressor();
    this.icScanAngleRank.initDecompressor();
    this.icPointSourceId.initDecompressor();
    this.mChangedValues.init();
    for (let i = 0; i < 256; i++) {
      this.mBitByte[i]?.init();
      this.mClassification[i]?.init();
      this.mUserData[i]?.init();
    }
    const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    this.X = v.getInt32(0, true);
    this.Y = v.getInt32(4, true);
    this.Z = v.getInt32(8, true);
    this.intensity = v.getUint16(12, true);
    this.byte14 = raw[14];
    this.classification = raw[15];
    this.scanAngleRank = v.getInt8(16);
    this.userData = raw[17];
    this.pointSourceId = v.getUint16(18, true);
  }
  private static median3(a: number, b: number, c: number): number {
    if (a < b) {
      if (b < c) return b;
      if (a < c) return c;
      return a;
    }
    if (a < c) return a;
    if (b < c) return c;
    return b;
  }
  readNext(): void {
    const dec = this.dec;
    const medianX = Point10ReaderV1.median3(this.lastXDiff[0], this.lastXDiff[1], this.lastXDiff[2]);
    const medianY = Point10ReaderV1.median3(this.lastYDiff[0], this.lastYDiff[1], this.lastYDiff[2]);
    const xDiff = this.icDx.decompress(medianX);
    this.X = (this.X + xDiff) | 0;
    let kBits = this.icDx.getK();
    const yDiff = this.icDy.decompress(medianY, kBits < 19 ? kBits : 19);
    this.Y = (this.Y + yDiff) | 0;
    kBits = Math.floor((kBits + this.icDy.getK()) / 2);
    this.Z = this.icZ.decompress(this.Z, kBits < 19 ? kBits : 19);
    const changedValues = dec.decodeSymbol(this.mChangedValues);
    if (changedValues) {
      if (changedValues & 32) {
        this.intensity = this.icIntensity.decompress(this.intensity) & 0xffff;
      }
      if (changedValues & 16) {
        let model = this.mBitByte[this.byte14];
        if (!model) {
          model = new SymbolModel(256);
          model.init();
          this.mBitByte[this.byte14] = model;
        }
        this.byte14 = dec.decodeSymbol(model);
      }
      if (changedValues & 8) {
        let model = this.mClassification[this.classification];
        if (!model) {
          model = new SymbolModel(256);
          model.init();
          this.mClassification[this.classification] = model;
        }
        this.classification = dec.decodeSymbol(model);
      }
      if (changedValues & 4) {
        this.scanAngleRank = (this.icScanAngleRank.decompress(this.scanAngleRank, kBits < 3 ? 1 : 0) << 24) >> 24;
      }
      if (changedValues & 2) {
        let model = this.mUserData[this.userData];
        if (!model) {
          model = new SymbolModel(256);
          model.init();
          this.mUserData[this.userData] = model;
        }
        this.userData = dec.decodeSymbol(model);
      }
      if (changedValues & 1) {
        this.pointSourceId = this.icPointSourceId.decompress(this.pointSourceId) & 0xffff;
      }
    }
    this.lastXDiff[this.lastIncr] = xDiff;
    this.lastYDiff[this.lastIncr] = yDiff;
    this.lastIncr++;
    if (this.lastIncr > 2) this.lastIncr = 0;
  }
  emit(cols: LasPointColumns, i: number, layout: LazPointLayout): void {
    cols.x[i] = this.X * layout.scale[0] + layout.offset[0];
    cols.y[i] = this.Y * layout.scale[1] + layout.offset[1];
    cols.z[i] = this.Z * layout.scale[2] + layout.offset[2];
    cols.intensity![i] = this.intensity;
    cols.returnNumber![i] = this.byte14 & 7;
    cols.numberOfReturns![i] = (this.byte14 >> 3) & 7;
    cols.scanDirectionFlag![i] = (this.byte14 >> 6) & 1;
    cols.edgeOfFlightLine![i] = (this.byte14 >> 7) & 1;
    cols.classification![i] = this.classification & 31;
    cols.scanAngle![i] = this.scanAngleRank;
    cols.userData![i] = this.userData;
    cols.pointSourceId![i] = this.pointSourceId;
  }
}

// GPS time shared state machine (v2 form; v3 POINT14 reuses it
// per scanner-channel context with a different 0diff model
// size and switch arithmetic — see GpsTimeMachine options).
interface GpsTimeMachineOptions {
  multiTotal: number;
  zeroDiffSymbols: number;
  /** LASZIP_GPSTIME_MULTI_CODE_FULL for this version. */
  codeFull: number;
  /** v2/v3 switch base: sequence advance when switching. */
  switchBase: number;
  /** In v3 the 0diff symbol 0 means "32-bit diff" and 1 means
   *  "full"; in v2 (standalone) 1 means diff and 2 means full. */
  zeroDiffDiffSymbol: number;
  zeroDiffFullSymbol: number;
  /** A 0diff symbol that means "no change" (v2's symbol 0),
   *  or -1 when every symbol is handled. */
  zeroDiffNoopSymbol: number;
  /** The multi symbol that means "time unchanged" and falls
   *  through with no stream consumption in the reference
   *  (v2 standalone: LASZIP_GPSTIME_MULTI_UNCHANGED = 511,
   *  which sits between the < 511 coded range and the 512
   *  full code), or -1 when the version has no such symbol
   *  (v3, whose full code is itself 511). */
  unchangedSymbol: number;
}

class GpsTimeMachine {
  last = 0;
  next = 0;
  readonly lastGpstime: bigint[] = [0n, 0n, 0n, 0n];
  readonly lastGpstimeDiff = [0, 0, 0, 0];
  readonly multiExtremeCounter = [0, 0, 0, 0];
  private readonly mMulti: SymbolModel;
  private readonly m0diff: SymbolModel;
  private readonly icGpstime: IntegerCompressor;
  constructor(private readonly dec: ArithmeticDecoder, private readonly opts: GpsTimeMachineOptions) {
    this.mMulti = new SymbolModel(opts.multiTotal);
    this.m0diff = new SymbolModel(opts.zeroDiffSymbols);
    this.icGpstime = new IntegerCompressor(dec, 32, 9);
  }
  init(firstBits: bigint): void {
    this.last = 0;
    this.next = 0;
    this.lastGpstimeDiff.fill(0);
    this.multiExtremeCounter.fill(0);
    this.mMulti.init();
    this.m0diff.init();
    this.icGpstime.initDecompressor();
    this.lastGpstime[0] = firstBits;
    this.lastGpstime[1] = 0n;
    this.lastGpstime[2] = 0n;
    this.lastGpstime[3] = 0n;
  }
  get bits(): bigint {
    return this.lastGpstime[this.last];
  }
  readNext(): void {
    const dec = this.dec;
    const MULTI = 500;
    const MULTI_MINUS = -10;
    const codeFull = this.opts.codeFull;
    for (;;) {
      if (this.lastGpstimeDiff[this.last] === 0) {
        const multi = dec.decodeSymbol(this.m0diff);
        if (multi === this.opts.zeroDiffNoopSymbol) {
          // no change at all (v2's symbol 0)
        } else if (multi === this.opts.zeroDiffDiffSymbol) {
          this.lastGpstimeDiff[this.last] = this.icGpstime.decompress(0, 0);
          this.lastGpstime[this.last] += BigInt(this.lastGpstimeDiff[this.last]);
          this.multiExtremeCounter[this.last] = 0;
        } else if (multi === this.opts.zeroDiffFullSymbol) {
          this.next = (this.next + 1) & 3;
          const hi = this.icGpstime.decompress(Number(BigInt.asIntN(32, this.lastGpstime[this.last] >> 32n)), 8);
          let v = (BigInt(hi) << 32n) & ((1n << 64n) - 1n);
          v |= BigInt(dec.readInt());
          this.lastGpstime[this.next] = BigInt.asIntN(64, v);
          this.last = this.next;
          this.lastGpstimeDiff[this.last] = 0;
          this.multiExtremeCounter[this.last] = 0;
        } else {
          this.last = (this.last + multi - this.opts.switchBase) & 3;
          continue;
        }
      } else {
        const multi0 = dec.decodeSymbol(this.mMulti);
        let multi = multi0;
        if (multi === this.opts.unchangedSymbol) {
          // time unchanged: the reference falls through and
          // consumes nothing more from the stream
        } else if (multi === 1) {
          this.lastGpstime[this.last] += BigInt(this.icGpstime.decompress(this.lastGpstimeDiff[this.last], 1));
          this.multiExtremeCounter[this.last] = 0;
        } else if (multi < codeFull) {
          let gpstimeDiff: number;
          if (multi === 0) {
            gpstimeDiff = this.icGpstime.decompress(0, 7);
            this.multiExtremeCounter[this.last]++;
            if (this.multiExtremeCounter[this.last] > 3) {
              this.lastGpstimeDiff[this.last] = gpstimeDiff;
              this.multiExtremeCounter[this.last] = 0;
            }
          } else if (multi < MULTI) {
            gpstimeDiff = this.icGpstime.decompress(multi * this.lastGpstimeDiff[this.last], multi < 10 ? 2 : 3);
          } else if (multi === MULTI) {
            gpstimeDiff = this.icGpstime.decompress(MULTI * this.lastGpstimeDiff[this.last], 4);
            this.multiExtremeCounter[this.last]++;
            if (this.multiExtremeCounter[this.last] > 3) {
              this.lastGpstimeDiff[this.last] = gpstimeDiff;
              this.multiExtremeCounter[this.last] = 0;
            }
          } else {
            multi = MULTI - multi;
            if (multi > MULTI_MINUS) {
              gpstimeDiff = this.icGpstime.decompress(multi * this.lastGpstimeDiff[this.last], 5);
            } else {
              gpstimeDiff = this.icGpstime.decompress(MULTI_MINUS * this.lastGpstimeDiff[this.last], 6);
              this.multiExtremeCounter[this.last]++;
              if (this.multiExtremeCounter[this.last] > 3) {
                this.lastGpstimeDiff[this.last] = gpstimeDiff;
                this.multiExtremeCounter[this.last] = 0;
              }
            }
          }
          this.lastGpstime[this.last] += BigInt(gpstimeDiff);
        } else if (multi === codeFull) {
          this.next = (this.next + 1) & 3;
          const hi = this.icGpstime.decompress(Number(BigInt.asIntN(32, this.lastGpstime[this.last] >> 32n)), 8);
          let v = (BigInt(hi) << 32n) & ((1n << 64n) - 1n);
          v |= BigInt(dec.readInt());
          this.lastGpstime[this.next] = BigInt.asIntN(64, v);
          this.last = this.next;
          this.lastGpstimeDiff[this.last] = 0;
          this.multiExtremeCounter[this.last] = 0;
        } else {
          this.last = (this.last + multi - codeFull) & 3;
          continue;
        }
      }
      break;
    }
  }
}

class GpsTimeReaderV2 implements ItemReader {
  readonly size = 8;
  private readonly machine: GpsTimeMachine;
  constructor(dec: ArithmeticDecoder) {
    this.machine = new GpsTimeMachine(dec, {
      multiTotal: 500 - -10 + 6,
      zeroDiffSymbols: 6,
      codeFull: 500 - -10 + 2,
      switchBase: 2,
      zeroDiffDiffSymbol: 1,
      zeroDiffFullSymbol: 2,
      zeroDiffNoopSymbol: 0,
      unchangedSymbol: 500 - -10 + 1,
    });
  }
  init(raw: Uint8Array): void {
    const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    this.machine.init(v.getBigInt64(0, true));
  }
  readNext(): void {
    this.machine.readNext();
  }
  emit(cols: LasPointColumns, i: number): void {
    cols.gpsTime![i] = bitsToF64(this.machine.bits);
  }
}

class GpsTimeReaderV1 implements ItemReader {
  readonly size = 8;
  private lastGpstime = 0n;
  private lastGpstimeDiff = 0;
  private multiExtremeCounter = 0;
  private readonly mMulti = new SymbolModel(512);
  private readonly m0diff = new SymbolModel(3);
  private readonly icGpstime: IntegerCompressor;
  constructor(private readonly dec: ArithmeticDecoder) {
    this.icGpstime = new IntegerCompressor(dec, 32, 6);
  }
  init(raw: Uint8Array): void {
    this.lastGpstimeDiff = 0;
    this.multiExtremeCounter = 0;
    this.mMulti.init();
    this.m0diff.init();
    this.icGpstime.initDecompressor();
    const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    this.lastGpstime = v.getBigInt64(0, true);
  }
  readNext(): void {
    const dec = this.dec;
    const MULTIMAX = 512;
    if (this.lastGpstimeDiff === 0) {
      const multi = dec.decodeSymbol(this.m0diff);
      if (multi === 1) {
        this.lastGpstimeDiff = this.icGpstime.decompress(0, 0);
        this.lastGpstime += BigInt(this.lastGpstimeDiff);
      } else if (multi === 2) {
        this.lastGpstime = dec.readInt64();
      }
    } else {
      const multi = dec.decodeSymbol(this.mMulti);
      if (multi < MULTIMAX - 2) {
        let gpstimeDiff: number;
        if (multi === 1) {
          gpstimeDiff = this.icGpstime.decompress(this.lastGpstimeDiff, 1);
          this.lastGpstimeDiff = gpstimeDiff;
          this.multiExtremeCounter = 0;
        } else if (multi === 0) {
          gpstimeDiff = this.icGpstime.decompress(Math.floor(this.lastGpstimeDiff / 4), 2);
          this.multiExtremeCounter++;
          if (this.multiExtremeCounter > 3) {
            this.lastGpstimeDiff = gpstimeDiff;
            this.multiExtremeCounter = 0;
          }
        } else if (multi < 10) {
          gpstimeDiff = this.icGpstime.decompress(multi * this.lastGpstimeDiff, 3);
        } else if (multi < 50) {
          gpstimeDiff = this.icGpstime.decompress(multi * this.lastGpstimeDiff, 4);
        } else {
          gpstimeDiff = this.icGpstime.decompress(multi * this.lastGpstimeDiff, 5);
          if (multi === MULTIMAX - 3) {
            this.multiExtremeCounter++;
            if (this.multiExtremeCounter > 3) {
              this.lastGpstimeDiff = gpstimeDiff;
              this.multiExtremeCounter = 0;
            }
          }
        }
        this.lastGpstime += BigInt(gpstimeDiff);
      } else if (multi < MULTIMAX - 1) {
        this.lastGpstime = dec.readInt64();
      }
    }
  }
  emit(cols: LasPointColumns, i: number): void {
    cols.gpsTime![i] = bitsToF64(this.lastGpstime);
  }
}

// RGB decoding shared by RGB12 v2 / RGB14 v3 (the "v2" form
// with the grey-correlation path) — parameterised by models.
function rgbV2Read(
  dec: ArithmeticDecoder,
  mByteUsed: SymbolModel,
  diffs: SymbolModel[],
  last: Uint16Array,
  out: Uint16Array,
): void {
  const sym = dec.decodeSymbol(mByteUsed);
  if (sym & 1) {
    const corr = dec.decodeSymbol(diffs[0]);
    out[0] = u8Fold(corr + (last[0] & 255));
  } else {
    out[0] = last[0] & 0xff;
  }
  if (sym & 2) {
    const corr = dec.decodeSymbol(diffs[1]);
    out[0] |= u8Fold(corr + (last[0] >> 8)) << 8;
  } else {
    out[0] |= last[0] & 0xff00;
  }
  if (sym & 64) {
    let diff = (out[0] & 0xff) - (last[0] & 0xff);
    if (sym & 4) {
      const corr = dec.decodeSymbol(diffs[2]);
      out[1] = u8Fold(corr + u8Clamp(diff + (last[1] & 255)));
    } else {
      out[1] = last[1] & 0xff;
    }
    if (sym & 16) {
      const corr = dec.decodeSymbol(diffs[4]);
      diff = Math.trunc((diff + ((out[1] & 0xff) - (last[1] & 0xff))) / 2);
      out[2] = u8Fold(corr + u8Clamp(diff + (last[2] & 255)));
    } else {
      out[2] = last[2] & 0xff;
    }
    diff = (out[0] >> 8) - (last[0] >> 8);
    if (sym & 8) {
      const corr = dec.decodeSymbol(diffs[3]);
      out[1] |= u8Fold(corr + u8Clamp(diff + (last[1] >> 8))) << 8;
    } else {
      out[1] |= last[1] & 0xff00;
    }
    if (sym & 32) {
      const corr = dec.decodeSymbol(diffs[5]);
      diff = Math.trunc((diff + ((out[1] >> 8) - (last[1] >> 8))) / 2);
      out[2] |= u8Fold(corr + u8Clamp(diff + (last[2] >> 8))) << 8;
    } else {
      out[2] |= last[2] & 0xff00;
    }
  } else {
    out[1] = out[0];
    out[2] = out[0];
  }
}

class RgbReaderV2 implements ItemReader {
  readonly size = 6;
  private readonly last = new Uint16Array(3);
  private readonly cur = new Uint16Array(3);
  private readonly mByteUsed = new SymbolModel(128);
  private readonly diffs: SymbolModel[] = [];
  constructor(private readonly dec: ArithmeticDecoder) {
    for (let i = 0; i < 6; i++) this.diffs.push(new SymbolModel(256));
  }
  init(raw: Uint8Array): void {
    this.mByteUsed.init();
    for (const d of this.diffs) d.init();
    const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    this.last[0] = v.getUint16(0, true);
    this.last[1] = v.getUint16(2, true);
    this.last[2] = v.getUint16(4, true);
    this.cur.set(this.last);
  }
  readNext(): void {
    rgbV2Read(this.dec, this.mByteUsed, this.diffs, this.last, this.cur);
    this.last.set(this.cur);
  }
  emit(cols: LasPointColumns, i: number): void {
    cols.color![i * 3] = this.cur[0];
    cols.color![i * 3 + 1] = this.cur[1];
    cols.color![i * 3 + 2] = this.cur[2];
  }
}

class RgbReaderV1 implements ItemReader {
  readonly size = 6;
  private readonly last = new Uint16Array(3);
  private readonly cur = new Uint16Array(3);
  private readonly mByteUsed = new SymbolModel(64);
  private readonly icRgb: IntegerCompressor;
  constructor(private readonly dec: ArithmeticDecoder) {
    this.icRgb = new IntegerCompressor(dec, 8, 6);
  }
  init(raw: Uint8Array): void {
    this.mByteUsed.init();
    this.icRgb.initDecompressor();
    const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    this.last[0] = v.getUint16(0, true);
    this.last[1] = v.getUint16(2, true);
    this.last[2] = v.getUint16(4, true);
    this.cur.set(this.last);
  }
  readNext(): void {
    const sym = this.dec.decodeSymbol(this.mByteUsed);
    const ic = this.icRgb;
    const L = this.last;
    const C = this.cur;
    C[0] = (sym & 1) ? ic.decompress(L[0] & 255, 0) & 0xff : L[0] & 0xff;
    C[0] |= (sym & 2) ? (ic.decompress(L[0] >> 8, 1) & 0xff) << 8 : L[0] & 0xff00;
    C[1] = (sym & 4) ? ic.decompress(L[1] & 255, 2) & 0xff : L[1] & 0xff;
    C[1] |= (sym & 8) ? (ic.decompress(L[1] >> 8, 3) & 0xff) << 8 : L[1] & 0xff00;
    C[2] = (sym & 16) ? ic.decompress(L[2] & 255, 4) & 0xff : L[2] & 0xff;
    C[2] |= (sym & 32) ? (ic.decompress(L[2] >> 8, 5) & 0xff) << 8 : L[2] & 0xff00;
    this.last.set(this.cur);
  }
  emit(cols: LasPointColumns, i: number): void {
    cols.color![i * 3] = this.cur[0];
    cols.color![i * 3 + 1] = this.cur[1];
    cols.color![i * 3 + 2] = this.cur[2];
  }
}

class WavepacketReaderV1 implements ItemReader {
  readonly size = 29;
  private readonly last = new Uint8Array(29);
  private readonly cur = new Uint8Array(29);
  private lastDiff32 = 0;
  private symLastOffsetDiff = 0;
  private readonly mPacketIndex = new SymbolModel(256);
  private readonly mOffsetDiff = [new SymbolModel(4), new SymbolModel(4), new SymbolModel(4), new SymbolModel(4)];
  private readonly icOffsetDiff: IntegerCompressor;
  private readonly icPacketSize: IntegerCompressor;
  private readonly icReturnPoint: IntegerCompressor;
  private readonly icXyz: IntegerCompressor;
  constructor(private readonly dec: ArithmeticDecoder) {
    this.icOffsetDiff = new IntegerCompressor(dec, 32);
    this.icPacketSize = new IntegerCompressor(dec, 32);
    this.icReturnPoint = new IntegerCompressor(dec, 32);
    this.icXyz = new IntegerCompressor(dec, 32, 3);
  }
  init(raw: Uint8Array): void {
    this.lastDiff32 = 0;
    this.symLastOffsetDiff = 0;
    this.mPacketIndex.init();
    for (const m of this.mOffsetDiff) m.init();
    this.icOffsetDiff.initDecompressor();
    this.icPacketSize.initDecompressor();
    this.icReturnPoint.initDecompressor();
    this.icXyz.initDecompressor();
    this.last.set(raw.subarray(0, 29));
    this.cur.set(this.last);
  }
  readNext(): void {
    const dec = this.dec;
    const cur = this.cur;
    cur[0] = dec.decodeSymbol(this.mPacketIndex);
    const lv = new DataView(this.last.buffer, this.last.byteOffset, 29);
    const lastOffset = lv.getBigUint64(1, true);
    const lastPacketSize = lv.getUint32(9, true);
    this.symLastOffsetDiff = dec.decodeSymbol(this.mOffsetDiff[this.symLastOffsetDiff]);
    let offset: bigint;
    if (this.symLastOffsetDiff === 0) {
      offset = lastOffset;
    } else if (this.symLastOffsetDiff === 1) {
      offset = lastOffset + BigInt(lastPacketSize);
    } else if (this.symLastOffsetDiff === 2) {
      this.lastDiff32 = this.icOffsetDiff.decompress(this.lastDiff32);
      offset = lastOffset + BigInt(this.lastDiff32);
    } else {
      offset = BigInt.asUintN(64, dec.readInt64());
    }
    const cv = new DataView(cur.buffer, cur.byteOffset, 29);
    cv.setBigUint64(1, BigInt.asUintN(64, offset), true);
    cv.setUint32(9, this.icPacketSize.decompress(lastPacketSize) >>> 0, true);
    cv.setInt32(13, this.icReturnPoint.decompress(lv.getInt32(13, true)), true);
    cv.setInt32(17, this.icXyz.decompress(lv.getInt32(17, true), 0), true);
    cv.setInt32(21, this.icXyz.decompress(lv.getInt32(21, true), 1), true);
    cv.setInt32(25, this.icXyz.decompress(lv.getInt32(25, true), 2), true);
    this.last.set(cur);
  }
  emit(cols: LasPointColumns, i: number): void {
    const w = cols.wavepacket!;
    const v = new DataView(this.cur.buffer, this.cur.byteOffset, 29);
    w.index[i] = this.cur[0];
    w.offset[i] = Number(v.getBigUint64(1, true));
    w.packetSize[i] = v.getUint32(9, true);
    w.returnPoint[i] = v.getFloat32(13, true);
    w.x[i] = v.getFloat32(17, true);
    w.y[i] = v.getFloat32(21, true);
    w.z[i] = v.getFloat32(25, true);
  }
}

class ByteReaderV2 implements ItemReader {
  private readonly last: Uint8Array;
  private readonly cur: Uint8Array;
  private readonly mByte: SymbolModel[] = [];
  constructor(private readonly dec: ArithmeticDecoder, readonly size: number) {
    this.last = new Uint8Array(size);
    this.cur = new Uint8Array(size);
    for (let i = 0; i < size; i++) this.mByte.push(new SymbolModel(256));
  }
  init(raw: Uint8Array): void {
    for (const m of this.mByte) m.init();
    this.last.set(raw.subarray(0, this.size));
    this.cur.set(this.last);
  }
  readNext(): void {
    for (let i = 0; i < this.size; i++) {
      this.cur[i] = u8Fold(this.last[i] + this.dec.decodeSymbol(this.mByte[i]));
    }
    this.last.set(this.cur);
  }
  emit(cols: LasPointColumns, i: number, layout: LazPointLayout): void {
    emitExtraBytes(cols, i, layout, this.cur);
  }
}

class ByteReaderV1 implements ItemReader {
  private readonly last: Uint8Array;
  private readonly cur: Uint8Array;
  private readonly icByte: IntegerCompressor;
  constructor(dec: ArithmeticDecoder, readonly size: number) {
    this.last = new Uint8Array(size);
    this.cur = new Uint8Array(size);
    this.icByte = new IntegerCompressor(dec, 8, size);
  }
  init(raw: Uint8Array): void {
    this.icByte.initDecompressor();
    this.last.set(raw.subarray(0, this.size));
    this.cur.set(this.last);
  }
  readNext(): void {
    for (let i = 0; i < this.size; i++) {
      this.cur[i] = this.icByte.decompress(this.last[i], i) & 0xff;
    }
    this.last.set(this.cur);
  }
  emit(cols: LasPointColumns, i: number, layout: LazPointLayout): void {
    emitExtraBytes(cols, i, layout, this.cur);
  }
}

// Extra Bytes values: decoded per the LASF_Spec attribute
// descriptions. A value equal to the declared nodata (when a
// nonzero nodata is declared) becomes NaN — the contract's
// "no value" mark. Scale/offset are applied when a scale is
// declared for the component.
const EXTRA_TYPE_SIZE = [0, 1, 1, 2, 2, 4, 4, 8, 8, 4, 8];
function readExtraScalar(view: DataView, offset: number, baseType: number): number {
  switch (baseType) {
    case 1: return view.getUint8(offset);
    case 2: return view.getInt8(offset);
    case 3: return view.getUint16(offset, true);
    case 4: return view.getInt16(offset, true);
    case 5: return view.getUint32(offset, true);
    case 6: return view.getInt32(offset, true);
    case 7: return Number(view.getBigUint64(offset, true));
    case 8: return Number(view.getBigInt64(offset, true));
    case 9: return view.getFloat32(offset, true);
    case 10: return view.getFloat64(offset, true);
    default: return NaN;
  }
}

function emitExtraBytes(cols: LasPointColumns, i: number, layout: LazPointLayout, raw: Uint8Array): void {
  const specs = layout.extraAttributes;
  if (specs.length === 0) {
    // No VLR description: keep the bytes as one opaque
    // attribute so nothing is silently dropped.
    const attr = cols.extraAttributes[0];
    if (attr) {
      for (let c = 0; c < attr.components; c++) attr.values[i * attr.components + c] = raw[c];
    }
    return;
  }
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  let offset = 0;
  for (let a = 0; a < specs.length; a++) {
    const spec = specs[a];
    const attr = cols.extraAttributes[a];
    const baseType = spec.dataType >= 1 && spec.dataType <= 30 ? ((spec.dataType - 1) % 10) + 1 : 0;
    const compSize = baseType >= 1 ? EXTRA_TYPE_SIZE[baseType] : 0;
    for (let c = 0; c < spec.components; c++) {
      let value: number;
      if (compSize > 0) {
        const rawValue = readExtraScalar(view, offset + c * compSize, baseType);
        const nd = spec.noData[c];
        if (nd !== 0 && rawValue === nd) {
          value = NaN;
        } else if (spec.scale[c] !== 0) {
          value = rawValue * spec.scale[c] + spec.offset[c];
        } else {
          value = rawValue;
        }
      } else {
        value = raw[offset + c];
      }
      attr.values[i * spec.components + c] = value;
    }
    offset += spec.byteSize;
  }
}

// ---------------------------------------------------------------------------
// Raw (first point of a chunk) emission
// ---------------------------------------------------------------------------

function point10RawEmit(raw: Uint8Array, cols: LasPointColumns, i: number, layout: LazPointLayout): void {
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  cols.x[i] = v.getInt32(0, true) * layout.scale[0] + layout.offset[0];
  cols.y[i] = v.getInt32(4, true) * layout.scale[1] + layout.offset[1];
  cols.z[i] = v.getInt32(8, true) * layout.scale[2] + layout.offset[2];
  cols.intensity![i] = v.getUint16(12, true);
  const b14 = raw[14];
  cols.returnNumber![i] = b14 & 7;
  cols.numberOfReturns![i] = (b14 >> 3) & 7;
  cols.scanDirectionFlag![i] = (b14 >> 6) & 1;
  cols.edgeOfFlightLine![i] = (b14 >> 7) & 1;
  cols.classification![i] = raw[15] & 31;
  cols.scanAngle![i] = v.getInt8(16);
  cols.userData![i] = raw[17];
  cols.pointSourceId![i] = v.getUint16(18, true);
}

function gpsRawEmit(raw: Uint8Array, cols: LasPointColumns, i: number): void {
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  cols.gpsTime![i] = v.getFloat64(0, true);
}

function rgbRawEmit(raw: Uint8Array, cols: LasPointColumns, i: number): void {
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  cols.color![i * 3] = v.getUint16(0, true);
  cols.color![i * 3 + 1] = v.getUint16(2, true);
  cols.color![i * 3 + 2] = v.getUint16(4, true);
}

function rgbNirRawEmit(raw: Uint8Array, cols: LasPointColumns, i: number): void {
  rgbRawEmit(raw, cols, i);
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  cols.nir![i] = v.getUint16(6, true);
}

function wavepacketRawEmit(raw: Uint8Array, cols: LasPointColumns, i: number): void {
  const w = cols.wavepacket!;
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  w.index[i] = raw[0];
  w.offset[i] = Number(v.getBigUint64(1, true));
  w.packetSize[i] = v.getUint32(9, true);
  w.returnPoint[i] = v.getFloat32(13, true);
  w.x[i] = v.getFloat32(17, true);
  w.y[i] = v.getFloat32(21, true);
  w.z[i] = v.getFloat32(25, true);
}

/** Parse a raw LAS 1.4 point record (30 bytes) into fields. */
interface Point14Fields {
  X: number; Y: number; Z: number;
  intensity: number;
  returnNumber: number; numberOfReturns: number;
  scannerChannel: number; classificationFlags: number;
  scanDirectionFlag: number; edgeOfFlightLine: number;
  classification: number; userData: number;
  scanAngle: number; pointSourceId: number;
  gpsTimeBits: bigint;
}
function parsePoint14Raw(raw: Uint8Array): Point14Fields {
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const b14 = raw[14];
  const b15 = raw[15];
  return {
    X: v.getInt32(0, true),
    Y: v.getInt32(4, true),
    Z: v.getInt32(8, true),
    intensity: v.getUint16(12, true),
    returnNumber: b14 & 15,
    numberOfReturns: (b14 >> 4) & 15,
    classificationFlags: b15 & 15,
    scannerChannel: (b15 >> 4) & 3,
    scanDirectionFlag: (b15 >> 6) & 1,
    edgeOfFlightLine: (b15 >> 7) & 1,
    classification: raw[16],
    userData: raw[17],
    scanAngle: v.getInt16(18, true),
    pointSourceId: v.getUint16(20, true),
    gpsTimeBits: v.getBigInt64(22, true),
  };
}

function point14FieldsEmit(f: Point14Fields, cols: LasPointColumns, i: number, layout: LazPointLayout): void {
  cols.x[i] = f.X * layout.scale[0] + layout.offset[0];
  cols.y[i] = f.Y * layout.scale[1] + layout.offset[1];
  cols.z[i] = f.Z * layout.scale[2] + layout.offset[2];
  cols.intensity![i] = f.intensity;
  cols.returnNumber![i] = f.returnNumber;
  cols.numberOfReturns![i] = f.numberOfReturns;
  cols.scanDirectionFlag![i] = f.scanDirectionFlag;
  cols.edgeOfFlightLine![i] = f.edgeOfFlightLine;
  cols.classification![i] = f.classification;
  cols.scanAngle![i] = f.scanAngle * 0.006;
  cols.userData![i] = f.userData;
  cols.pointSourceId![i] = f.pointSourceId;
  cols.gpsTime![i] = bitsToF64(f.gpsTimeBits);
}

// ---------------------------------------------------------------------------
// Layered (LAS 1.4, item version 3) readers
// ---------------------------------------------------------------------------

interface SharedContext {
  value: number;
}

interface LayeredItemReader {
  readonly size: number;
  chunkSizes(src: ByteReader): void;
  initLayered(raw: Uint8Array, src: ByteReader, shared: SharedContext): void;
  readNext(shared: SharedContext): void;
  emit(cols: LasPointColumns, i: number, layout: LazPointLayout): void;
  emitRaw(raw: Uint8Array, cols: LasPointColumns, i: number, layout: LazPointLayout): void;
}

class Point14Context {
  unused = true;
  created = false;
  // last point state
  X = 0; Y = 0; Z = 0;
  intensity = 0;
  returnNumber = 0; numberOfReturns = 0;
  scannerChannel = 0; classificationFlags = 0;
  scanDirectionFlag = 0; edgeOfFlightLine = 0;
  classification = 0; userData = 0;
  scanAngle = 0; pointSourceId = 0;
  gpsTimeBits = 0n;
  gpsTimeChange = false;
  // models / compressors (created once, bound to layer decoders)
  mChangedValues: SymbolModel[] = [];
  mScannerChannel: SymbolModel | null = null;
  mNumberOfReturns: (SymbolModel | null)[] = new Array(16).fill(null);
  mReturnNumber: (SymbolModel | null)[] = new Array(16).fill(null);
  mReturnNumberGpsSame: SymbolModel | null = null;
  icDX: IntegerCompressor | null = null;
  icDY: IntegerCompressor | null = null;
  icZ: IntegerCompressor | null = null;
  icIntensity: IntegerCompressor | null = null;
  icScanAngle: IntegerCompressor | null = null;
  icPointSourceId: IntegerCompressor | null = null;
  mClassification: (SymbolModel | null)[] = new Array(64).fill(null);
  mFlags: (SymbolModel | null)[] = new Array(64).fill(null);
  mUserData: (SymbolModel | null)[] = new Array(64).fill(null);
  gpsMachine: GpsTimeMachine | null = null;
  lastXDiffMedian5: StreamingMedian5[] = [];
  lastYDiffMedian5: StreamingMedian5[] = [];
  lastZ = new Float64Array(8);
  lastIntensity = new Float64Array(8);
  constructor() {
    for (let i = 0; i < 12; i++) {
      this.lastXDiffMedian5.push(new StreamingMedian5());
      this.lastYDiffMedian5.push(new StreamingMedian5());
    }
  }
  setFromFields(f: Point14Fields): void {
    this.X = f.X; this.Y = f.Y; this.Z = f.Z;
    this.intensity = f.intensity;
    this.returnNumber = f.returnNumber;
    this.numberOfReturns = f.numberOfReturns;
    this.scannerChannel = f.scannerChannel;
    this.classificationFlags = f.classificationFlags;
    this.scanDirectionFlag = f.scanDirectionFlag;
    this.edgeOfFlightLine = f.edgeOfFlightLine;
    this.classification = f.classification;
    this.userData = f.userData;
    this.scanAngle = f.scanAngle;
    this.pointSourceId = f.pointSourceId;
    this.gpsTimeBits = f.gpsTimeBits;
  }
  toFields(): Point14Fields {
    return {
      X: this.X, Y: this.Y, Z: this.Z,
      intensity: this.intensity,
      returnNumber: this.returnNumber,
      numberOfReturns: this.numberOfReturns,
      scannerChannel: this.scannerChannel,
      classificationFlags: this.classificationFlags,
      scanDirectionFlag: this.scanDirectionFlag,
      edgeOfFlightLine: this.edgeOfFlightLine,
      classification: this.classification,
      userData: this.userData,
      scanAngle: this.scanAngle,
      pointSourceId: this.pointSourceId,
      gpsTimeBits: this.gpsTimeBits,
    };
  }
}

class Point14Reader implements LayeredItemReader {
  readonly size = 30;
  private numBytes = new Array(9).fill(0);
  private readonly decXY = new ArithmeticDecoder();
  private readonly decZ = new ArithmeticDecoder();
  private readonly decClassification = new ArithmeticDecoder();
  private readonly decFlags = new ArithmeticDecoder();
  private readonly decIntensity = new ArithmeticDecoder();
  private readonly decScanAngle = new ArithmeticDecoder();
  private readonly decUserData = new ArithmeticDecoder();
  private readonly decPointSource = new ArithmeticDecoder();
  private readonly decGpsTime = new ArithmeticDecoder();
  private changedZ = false;
  private changedClassification = false;
  private changedFlags = false;
  private changedIntensity = false;
  private changedScanAngle = false;
  private changedUserData = false;
  private changedPointSource = false;
  private changedGpsTime = false;
  private readonly contexts: Point14Context[] = [new Point14Context(), new Point14Context(), new Point14Context(), new Point14Context()];
  private currentContext = 0;

  chunkSizes(src: ByteReader): void {
    for (let i = 0; i < 9; i++) this.numBytes[i] = src.u32le();
  }

  initLayered(raw: Uint8Array, src: ByteReader, shared: SharedContext): void {
    const layer = (idx: number, dec: ArithmeticDecoder): boolean => {
      const n = this.numBytes[idx];
      if (n > 0) {
        dec.init(new ByteReader(src.readRaw(n)));
        return true;
      }
      return false;
    };
    // XY layer is consumed unconditionally
    {
      const n = this.numBytes[0];
      this.decXY.init(new ByteReader(src.readRaw(n)));
    }
    this.changedZ = layer(1, this.decZ);
    this.changedClassification = layer(2, this.decClassification);
    this.changedFlags = layer(3, this.decFlags);
    this.changedIntensity = layer(4, this.decIntensity);
    this.changedScanAngle = layer(5, this.decScanAngle);
    this.changedUserData = layer(6, this.decUserData);
    this.changedPointSource = layer(7, this.decPointSource);
    this.changedGpsTime = layer(8, this.decGpsTime);
    for (const c of this.contexts) c.unused = true;
    const fields = parsePoint14Raw(raw);
    this.currentContext = fields.scannerChannel;
    shared.value = this.currentContext;
    this.createAndInit(this.currentContext, fields);
  }

  private createAndInit(context: number, fields: Point14Fields): void {
    const ctx = this.contexts[context];
    if (!ctx.created) {
      ctx.mChangedValues = [];
      for (let i = 0; i < 8; i++) ctx.mChangedValues.push(new SymbolModel(128));
      ctx.mScannerChannel = new SymbolModel(3);
      ctx.mReturnNumberGpsSame = new SymbolModel(13);
      ctx.icDX = new IntegerCompressor(this.decXY, 32, 2);
      ctx.icDY = new IntegerCompressor(this.decXY, 32, 22);
      ctx.icZ = new IntegerCompressor(this.decZ, 32, 20);
      ctx.icIntensity = new IntegerCompressor(this.decIntensity, 16, 4);
      ctx.icScanAngle = new IntegerCompressor(this.decScanAngle, 16, 2);
      ctx.icPointSourceId = new IntegerCompressor(this.decPointSource, 16);
      ctx.gpsMachine = new GpsTimeMachine(this.decGpsTime, {
        multiTotal: 500 - -10 + 5,
        zeroDiffSymbols: 5,
        codeFull: 500 - -10 + 1,
        switchBase: 1,
        zeroDiffDiffSymbol: 0,
        zeroDiffFullSymbol: 1,
        zeroDiffNoopSymbol: -1,
        unchangedSymbol: -1,
      });
      ctx.created = true;
    }
    for (const m of ctx.mChangedValues) m.init();
    ctx.mScannerChannel!.init();
    for (let i = 0; i < 16; i++) {
      ctx.mNumberOfReturns[i]?.init();
      ctx.mReturnNumber[i]?.init();
    }
    ctx.mReturnNumberGpsSame!.init();
    ctx.icDX!.initDecompressor();
    ctx.icDY!.initDecompressor();
    for (let i = 0; i < 12; i++) {
      ctx.lastXDiffMedian5[i].init();
      ctx.lastYDiffMedian5[i].init();
    }
    ctx.icZ!.initDecompressor();
    for (let i = 0; i < 8; i++) ctx.lastZ[i] = fields.Z;
    for (let i = 0; i < 64; i++) {
      ctx.mClassification[i]?.init();
      ctx.mFlags[i]?.init();
      ctx.mUserData[i]?.init();
    }
    ctx.icIntensity!.initDecompressor();
    for (let i = 0; i < 8; i++) ctx.lastIntensity[i] = fields.intensity;
    ctx.icScanAngle!.initDecompressor();
    ctx.icPointSourceId!.initDecompressor();
    ctx.gpsMachine!.init(fields.gpsTimeBits);
    ctx.setFromFields(fields);
    ctx.gpsTimeChange = false;
    ctx.unused = false;
  }

  readNext(shared: SharedContext): void {
    let ctx = this.contexts[this.currentContext];
    // returns_XY layer
    let lpr = ctx.returnNumber === 1 ? 1 : 0;
    lpr += ctx.returnNumber >= ctx.numberOfReturns ? 2 : 0;
    lpr += ctx.gpsTimeChange ? 4 : 0;
    const changedValues = this.decXY.decodeSymbol(ctx.mChangedValues[lpr]);
    if (changedValues & 64) {
      const diff = this.decXY.decodeSymbol(ctx.mScannerChannel!);
      const scannerChannel = (this.currentContext + diff + 1) % 4;
      if (this.contexts[scannerChannel].unused) {
        this.createAndInit(scannerChannel, ctx.toFields());
      }
      this.currentContext = scannerChannel;
      shared.value = scannerChannel;
      ctx = this.contexts[scannerChannel];
      ctx.scannerChannel = scannerChannel;
    }
    const pointSourceChange = (changedValues & 32) !== 0;
    const gpsTimeChange = (changedValues & 16) !== 0;
    const scanAngleChange = (changedValues & 8) !== 0;
    const lastN = ctx.numberOfReturns;
    const lastR = ctx.returnNumber;
    let n: number;
    if (changedValues & 4) {
      let model = ctx.mNumberOfReturns[lastN];
      if (!model) {
        model = new SymbolModel(16);
        model.init();
        ctx.mNumberOfReturns[lastN] = model;
      }
      n = this.decXY.decodeSymbol(model);
      ctx.numberOfReturns = n;
    } else {
      n = lastN;
    }
    let r: number;
    const lowBits = changedValues & 3;
    if (lowBits === 0) {
      r = lastR;
    } else if (lowBits === 1) {
      r = (lastR + 1) % 16;
      ctx.returnNumber = r;
    } else if (lowBits === 2) {
      r = (lastR + 15) % 16;
      ctx.returnNumber = r;
    } else {
      if (gpsTimeChange) {
        let model = ctx.mReturnNumber[lastR];
        if (!model) {
          model = new SymbolModel(16);
          model.init();
          ctx.mReturnNumber[lastR] = model;
        }
        r = this.decXY.decodeSymbol(model);
      } else {
        const sym = this.decXY.decodeSymbol(ctx.mReturnNumberGpsSame!);
        r = (lastR + sym + 2) % 16;
      }
      ctx.returnNumber = r;
    }
    const m = NUMBER_RETURN_MAP_6CTX[n][r];
    const l = NUMBER_RETURN_LEVEL_8CTX[n][r];
    let cpr = r === 1 ? 2 : 0;
    cpr += r >= n ? 1 : 0;
    // X
    let median = ctx.lastXDiffMedian5[(m << 1) | (gpsTimeChange ? 1 : 0)].get();
    let diff = ctx.icDX!.decompress(median, n === 1 ? 1 : 0);
    ctx.X = (ctx.X + diff) | 0;
    ctx.lastXDiffMedian5[(m << 1) | (gpsTimeChange ? 1 : 0)].add(diff);
    // Y
    median = ctx.lastYDiffMedian5[(m << 1) | (gpsTimeChange ? 1 : 0)].get();
    const kBits = ctx.icDX!.getK();
    diff = ctx.icDY!.decompress(median, (n === 1 ? 1 : 0) + (kBits < 20 ? zeroBit0(kBits) : 20));
    ctx.Y = (ctx.Y + diff) | 0;
    ctx.lastYDiffMedian5[(m << 1) | (gpsTimeChange ? 1 : 0)].add(diff);
    // Z layer
    if (this.changedZ) {
      const kBitsZ = Math.floor((ctx.icDX!.getK() + ctx.icDY!.getK()) / 2);
      ctx.Z = ctx.icZ!.decompress(ctx.lastZ[l], (n === 1 ? 1 : 0) + (kBitsZ < 18 ? zeroBit0(kBitsZ) : 18));
      ctx.lastZ[l] = ctx.Z;
    }
    // classification layer
    if (this.changedClassification) {
      const lastClassification = ctx.classification;
      const ccc = ((lastClassification & 0x1f) << 1) + (cpr === 3 ? 1 : 0);
      let model = ctx.mClassification[ccc];
      if (!model) {
        model = new SymbolModel(256);
        model.init();
        ctx.mClassification[ccc] = model;
      }
      ctx.classification = this.decClassification.decodeSymbol(model);
    }
    // flags layer
    if (this.changedFlags) {
      const lastFlags = (ctx.edgeOfFlightLine << 5) | (ctx.scanDirectionFlag << 4) | ctx.classificationFlags;
      let model = ctx.mFlags[lastFlags];
      if (!model) {
        model = new SymbolModel(64);
        model.init();
        ctx.mFlags[lastFlags] = model;
      }
      const flags = this.decFlags.decodeSymbol(model);
      ctx.edgeOfFlightLine = (flags & 32) !== 0 ? 1 : 0;
      ctx.scanDirectionFlag = (flags & 16) !== 0 ? 1 : 0;
      ctx.classificationFlags = flags & 0x0f;
    }
    // intensity layer
    if (this.changedIntensity) {
      const idx = (cpr << 1) | (gpsTimeChange ? 1 : 0);
      const intensity = ctx.icIntensity!.decompress(ctx.lastIntensity[idx], cpr) & 0xffff;
      ctx.lastIntensity[idx] = intensity;
      ctx.intensity = intensity;
    }
    // scan angle layer
    if (this.changedScanAngle && scanAngleChange) {
      ctx.scanAngle = (ctx.icScanAngle!.decompress(ctx.scanAngle, gpsTimeChange ? 1 : 0) << 16) >> 16;
    }
    // user data layer
    if (this.changedUserData) {
      const key = Math.floor(ctx.userData / 4);
      let model = ctx.mUserData[key];
      if (!model) {
        model = new SymbolModel(256);
        model.init();
        ctx.mUserData[key] = model;
      }
      ctx.userData = this.decUserData.decodeSymbol(model);
    }
    // point source layer
    if (this.changedPointSource && pointSourceChange) {
      ctx.pointSourceId = ctx.icPointSourceId!.decompress(ctx.pointSourceId) & 0xffff;
    }
    // gps time layer
    if (this.changedGpsTime && gpsTimeChange) {
      ctx.gpsMachine!.readNext();
      ctx.gpsTimeBits = ctx.gpsMachine!.bits;
    }
    ctx.gpsTimeChange = gpsTimeChange;
  }

  emit(cols: LasPointColumns, i: number, layout: LazPointLayout): void {
    point14FieldsEmit(this.contexts[this.currentContext].toFields(), cols, i, layout);
  }
  emitRaw(raw: Uint8Array, cols: LasPointColumns, i: number, layout: LazPointLayout): void {
    point14FieldsEmit(parsePoint14Raw(raw), cols, i, layout);
  }
}

// ---------------------------------------------------------------------------
// Layered RGB14 / RGBNIR14 / WAVEPACKET14 / BYTE14 readers
// ---------------------------------------------------------------------------

class Rgb14Context {
  unused = true;
  created = false;
  last = new Uint16Array(3);
  mByteUsed: SymbolModel | null = null;
  diffs: SymbolModel[] = [];
}

class Rgb14Reader implements LayeredItemReader {
  readonly size = 6;
  private numBytes = 0;
  private readonly decRGB = new ArithmeticDecoder();
  private changed = false;
  private readonly contexts: Rgb14Context[] = [new Rgb14Context(), new Rgb14Context(), new Rgb14Context(), new Rgb14Context()];
  private currentContext = 0;
  private readonly out = new Uint16Array(3);

  chunkSizes(src: ByteReader): void {
    this.numBytes = src.u32le();
  }
  initLayered(raw: Uint8Array, src: ByteReader, shared: SharedContext): void {
    if (this.numBytes > 0) {
      this.decRGB.init(new ByteReader(src.readRaw(this.numBytes)));
      this.changed = true;
    } else {
      this.changed = false;
    }
    for (const c of this.contexts) c.unused = true;
    this.currentContext = shared.value;
    const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const first = new Uint16Array([v.getUint16(0, true), v.getUint16(2, true), v.getUint16(4, true)]);
    this.createAndInit(this.currentContext, first);
  }
  private createAndInit(context: number, first: Uint16Array): void {
    const ctx = this.contexts[context];
    if (!ctx.created) {
      ctx.mByteUsed = new SymbolModel(128);
      ctx.diffs = [];
      for (let i = 0; i < 6; i++) ctx.diffs.push(new SymbolModel(256));
      ctx.created = true;
    }
    ctx.mByteUsed!.init();
    for (const d of ctx.diffs) d.init();
    ctx.last.set(first);
    ctx.unused = false;
  }
  readNext(shared: SharedContext): void {
    let ctx = this.contexts[this.currentContext];
    if (this.currentContext !== shared.value) {
      const prevLast = ctx.last;
      this.currentContext = shared.value;
      if (this.contexts[this.currentContext].unused) {
        this.createAndInit(this.currentContext, prevLast);
      }
      ctx = this.contexts[this.currentContext];
    }
    if (this.changed) {
      rgbV2Read(this.decRGB, ctx.mByteUsed!, ctx.diffs, ctx.last, this.out);
      ctx.last.set(this.out);
    }
  }
  emit(cols: LasPointColumns, i: number): void {
    const last = this.contexts[this.currentContext].last;
    cols.color![i * 3] = last[0];
    cols.color![i * 3 + 1] = last[1];
    cols.color![i * 3 + 2] = last[2];
  }
  emitRaw(raw: Uint8Array, cols: LasPointColumns, i: number): void {
    rgbRawEmit(raw, cols, i);
  }
}

class RgbNir14Context {
  unused = true;
  created = false;
  last = new Uint16Array(4);
  mRgbBytesUsed: SymbolModel | null = null;
  rgbDiffs: SymbolModel[] = [];
  mNirBytesUsed: SymbolModel | null = null;
  nirDiffs: SymbolModel[] = [];
}

class RgbNir14Reader implements LayeredItemReader {
  readonly size = 8;
  private numBytesRGB = 0;
  private numBytesNIR = 0;
  private readonly decRGB = new ArithmeticDecoder();
  private readonly decNIR = new ArithmeticDecoder();
  private changedRGB = false;
  private changedNIR = false;
  private readonly contexts: RgbNir14Context[] = [new RgbNir14Context(), new RgbNir14Context(), new RgbNir14Context(), new RgbNir14Context()];
  private currentContext = 0;
  private readonly out = new Uint16Array(4);

  chunkSizes(src: ByteReader): void {
    this.numBytesRGB = src.u32le();
    this.numBytesNIR = src.u32le();
  }
  initLayered(raw: Uint8Array, src: ByteReader, shared: SharedContext): void {
    if (this.numBytesRGB > 0) {
      this.decRGB.init(new ByteReader(src.readRaw(this.numBytesRGB)));
      this.changedRGB = true;
    } else this.changedRGB = false;
    if (this.numBytesNIR > 0) {
      this.decNIR.init(new ByteReader(src.readRaw(this.numBytesNIR)));
      this.changedNIR = true;
    } else this.changedNIR = false;
    for (const c of this.contexts) c.unused = true;
    this.currentContext = shared.value;
    const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const first = new Uint16Array([v.getUint16(0, true), v.getUint16(2, true), v.getUint16(4, true), v.getUint16(6, true)]);
    this.createAndInit(this.currentContext, first);
  }
  private createAndInit(context: number, first: Uint16Array): void {
    const ctx = this.contexts[context];
    if (!ctx.created) {
      ctx.mRgbBytesUsed = new SymbolModel(128);
      ctx.rgbDiffs = [];
      for (let i = 0; i < 6; i++) ctx.rgbDiffs.push(new SymbolModel(256));
      ctx.mNirBytesUsed = new SymbolModel(4);
      ctx.nirDiffs = [new SymbolModel(256), new SymbolModel(256)];
      ctx.created = true;
    }
    ctx.mRgbBytesUsed!.init();
    for (const d of ctx.rgbDiffs) d.init();
    ctx.mNirBytesUsed!.init();
    for (const d of ctx.nirDiffs) d.init();
    ctx.last.set(first);
    ctx.unused = false;
  }
  readNext(shared: SharedContext): void {
    let ctx = this.contexts[this.currentContext];
    if (this.currentContext !== shared.value) {
      const prevLast = ctx.last;
      this.currentContext = shared.value;
      if (this.contexts[this.currentContext].unused) {
        this.createAndInit(this.currentContext, prevLast);
      }
      ctx = this.contexts[this.currentContext];
    }
    this.out.set(ctx.last);
    if (this.changedRGB) {
      rgbV2Read(this.decRGB, ctx.mRgbBytesUsed!, ctx.rgbDiffs, ctx.last, this.out);
    }
    if (this.changedNIR) {
      const sym = this.decNIR.decodeSymbol(ctx.mNirBytesUsed!);
      if (sym & 1) {
        const corr = this.decNIR.decodeSymbol(ctx.nirDiffs[0]);
        this.out[3] = u8Fold(corr + (ctx.last[3] & 255));
      } else {
        this.out[3] = ctx.last[3] & 0xff;
      }
      if (sym & 2) {
        const corr = this.decNIR.decodeSymbol(ctx.nirDiffs[1]);
        this.out[3] |= u8Fold(corr + (ctx.last[3] >> 8)) << 8;
      } else {
        this.out[3] |= ctx.last[3] & 0xff00;
      }
    }
    ctx.last.set(this.out);
  }
  emit(cols: LasPointColumns, i: number): void {
    const last = this.contexts[this.currentContext].last;
    cols.color![i * 3] = last[0];
    cols.color![i * 3 + 1] = last[1];
    cols.color![i * 3 + 2] = last[2];
    cols.nir![i] = last[3];
  }
  emitRaw(raw: Uint8Array, cols: LasPointColumns, i: number): void {
    rgbNirRawEmit(raw, cols, i);
  }
}

class Wavepacket14Context {
  unused = true;
  created = false;
  last = new Uint8Array(29);
  lastDiff32 = 0;
  symLastOffsetDiff = 0;
  mPacketIndex: SymbolModel | null = null;
  mOffsetDiff: SymbolModel[] = [];
  icOffsetDiff: IntegerCompressor | null = null;
  icPacketSize: IntegerCompressor | null = null;
  icReturnPoint: IntegerCompressor | null = null;
  icXyz: IntegerCompressor | null = null;
}

class Wavepacket14Reader implements LayeredItemReader {
  readonly size = 29;
  private numBytes = 0;
  private readonly decWave = new ArithmeticDecoder();
  private changed = false;
  private readonly contexts: Wavepacket14Context[] = [new Wavepacket14Context(), new Wavepacket14Context(), new Wavepacket14Context(), new Wavepacket14Context()];
  private currentContext = 0;
  private readonly cur = new Uint8Array(29);

  chunkSizes(src: ByteReader): void {
    this.numBytes = src.u32le();
  }
  initLayered(raw: Uint8Array, src: ByteReader, shared: SharedContext): void {
    if (this.numBytes > 0) {
      this.decWave.init(new ByteReader(src.readRaw(this.numBytes)));
      this.changed = true;
    } else this.changed = false;
    for (const c of this.contexts) c.unused = true;
    this.currentContext = shared.value;
    this.createAndInit(this.currentContext, raw);
  }
  private createAndInit(context: number, first: Uint8Array): void {
    const ctx = this.contexts[context];
    if (!ctx.created) {
      ctx.mPacketIndex = new SymbolModel(256);
      ctx.mOffsetDiff = [new SymbolModel(4), new SymbolModel(4), new SymbolModel(4), new SymbolModel(4)];
      ctx.icOffsetDiff = new IntegerCompressor(this.decWave, 32);
      ctx.icPacketSize = new IntegerCompressor(this.decWave, 32);
      ctx.icReturnPoint = new IntegerCompressor(this.decWave, 32);
      ctx.icXyz = new IntegerCompressor(this.decWave, 32, 3);
      ctx.created = true;
    }
    ctx.mPacketIndex!.init();
    for (const m of ctx.mOffsetDiff) m.init();
    ctx.icOffsetDiff!.initDecompressor();
    ctx.icPacketSize!.initDecompressor();
    ctx.icReturnPoint!.initDecompressor();
    ctx.icXyz!.initDecompressor();
    ctx.lastDiff32 = 0;
    ctx.symLastOffsetDiff = 0;
    ctx.last.set(first.subarray(0, 29));
    ctx.unused = false;
  }
  readNext(shared: SharedContext): void {
    let ctx = this.contexts[this.currentContext];
    if (this.currentContext !== shared.value) {
      const prevLast = ctx.last;
      this.currentContext = shared.value;
      if (this.contexts[this.currentContext].unused) {
        this.createAndInit(this.currentContext, prevLast);
      }
      ctx = this.contexts[this.currentContext];
    }
    if (!this.changed) return;
    const dec = this.decWave;
    const cur = this.cur;
    cur[0] = dec.decodeSymbol(ctx.mPacketIndex!);
    const lv = new DataView(ctx.last.buffer, ctx.last.byteOffset, 29);
    const lastOffset = lv.getBigUint64(1, true);
    const lastPacketSize = lv.getUint32(9, true);
    ctx.symLastOffsetDiff = dec.decodeSymbol(ctx.mOffsetDiff[ctx.symLastOffsetDiff]);
    let offset: bigint;
    if (ctx.symLastOffsetDiff === 0) offset = lastOffset;
    else if (ctx.symLastOffsetDiff === 1) offset = lastOffset + BigInt(lastPacketSize);
    else if (ctx.symLastOffsetDiff === 2) {
      ctx.lastDiff32 = ctx.icOffsetDiff!.decompress(ctx.lastDiff32);
      offset = lastOffset + BigInt(ctx.lastDiff32);
    } else {
      offset = BigInt.asUintN(64, dec.readInt64());
    }
    const cv = new DataView(cur.buffer, cur.byteOffset, 29);
    cv.setBigUint64(1, BigInt.asUintN(64, offset), true);
    cv.setUint32(9, ctx.icPacketSize!.decompress(lastPacketSize) >>> 0, true);
    cv.setInt32(13, ctx.icReturnPoint!.decompress(lv.getInt32(13, true)), true);
    cv.setInt32(17, ctx.icXyz!.decompress(lv.getInt32(17, true), 0), true);
    cv.setInt32(21, ctx.icXyz!.decompress(lv.getInt32(21, true), 1), true);
    cv.setInt32(25, ctx.icXyz!.decompress(lv.getInt32(25, true), 2), true);
    ctx.last.set(cur);
  }
  emit(cols: LasPointColumns, i: number): void {
    const w = cols.wavepacket!;
    const last = this.contexts[this.currentContext].last;
    const v = new DataView(last.buffer, last.byteOffset, 29);
    w.index[i] = last[0];
    w.offset[i] = Number(v.getBigUint64(1, true));
    w.packetSize[i] = v.getUint32(9, true);
    w.returnPoint[i] = v.getFloat32(13, true);
    w.x[i] = v.getFloat32(17, true);
    w.y[i] = v.getFloat32(21, true);
    w.z[i] = v.getFloat32(25, true);
  }
  emitRaw(raw: Uint8Array, cols: LasPointColumns, i: number): void {
    wavepacketRawEmit(raw, cols, i);
  }
}

class Byte14Context {
  unused = true;
  created = false;
  last: Uint8Array;
  mBytes: SymbolModel[] = [];
  constructor(n: number) {
    this.last = new Uint8Array(n);
  }
}

class Byte14Reader implements LayeredItemReader {
  private numBytes: number[];
  private readonly decBytes: ArithmeticDecoder[] = [];
  private changed: boolean[];
  private readonly contexts: Byte14Context[] = [];
  private currentContext = 0;
  constructor(readonly size: number) {
    this.numBytes = new Array(size).fill(0);
    this.changed = new Array(size).fill(false);
    for (let i = 0; i < size; i++) this.decBytes.push(new ArithmeticDecoder());
    for (let c = 0; c < 4; c++) this.contexts.push(new Byte14Context(size));
  }
  chunkSizes(src: ByteReader): void {
    for (let i = 0; i < this.size; i++) this.numBytes[i] = src.u32le();
  }
  initLayered(raw: Uint8Array, src: ByteReader, shared: SharedContext): void {
    for (let i = 0; i < this.size; i++) {
      if (this.numBytes[i] > 0) {
        this.decBytes[i].init(new ByteReader(src.readRaw(this.numBytes[i])));
        this.changed[i] = true;
      } else this.changed[i] = false;
    }
    for (const c of this.contexts) c.unused = true;
    this.currentContext = shared.value;
    this.createAndInit(this.currentContext, raw);
  }
  private createAndInit(context: number, first: Uint8Array): void {
    const ctx = this.contexts[context];
    if (!ctx.created) {
      ctx.mBytes = [];
      for (let i = 0; i < this.size; i++) ctx.mBytes.push(new SymbolModel(256));
      ctx.created = true;
    }
    for (const m of ctx.mBytes) m.init();
    ctx.last.set(first.subarray(0, this.size));
    ctx.unused = false;
  }
  readNext(shared: SharedContext): void {
    let ctx = this.contexts[this.currentContext];
    if (this.currentContext !== shared.value) {
      const prevLast = ctx.last;
      this.currentContext = shared.value;
      if (this.contexts[this.currentContext].unused) {
        this.createAndInit(this.currentContext, prevLast);
      }
      ctx = this.contexts[this.currentContext];
    }
    for (let i = 0; i < this.size; i++) {
      if (this.changed[i]) {
        ctx.last[i] = u8Fold(ctx.last[i] + this.decBytes[i].decodeSymbol(ctx.mBytes[i]));
      }
    }
  }
  emit(cols: LasPointColumns, i: number, layout: LazPointLayout): void {
    emitExtraBytes(cols, i, layout, this.contexts[this.currentContext].last);
  }
  emitRaw(raw: Uint8Array, cols: LasPointColumns, i: number, layout: LazPointLayout): void {
    emitExtraBytes(cols, i, layout, raw);
  }
}

// ---------------------------------------------------------------------------
// Orchestration: LASzip VLR description, chunk table, chunk loop
// ---------------------------------------------------------------------------

/** The LASzip VLR payload, parsed by the ingest layer. */
export interface LaszipDescription {
  compressor: number;
  coder: number;
  versionMajor: number;
  versionMinor: number;
  versionRevision: number;
  chunkSize: number;
  items: { type: number; size: number; version: number }[];
}

const ITEM_BYTE = 0;
const ITEM_POINT10 = 6;
const ITEM_GPSTIME11 = 7;
const ITEM_RGB12 = 8;
const ITEM_WAVEPACKET13 = 9;
const ITEM_POINT14 = 10;
const ITEM_RGB14 = 11;
const ITEM_RGBNIR14 = 12;
const ITEM_WAVEPACKET14 = 13;
const ITEM_BYTE14 = 14;

function allocateColumns(layout: LazPointLayout, items: LaszipDescription['items']): LasPointColumns {
  const n = layout.pointCount;
  const cols: LasPointColumns = {
    count: n,
    x: allocF64(n),
    y: allocF64(n),
    z: allocF64(n),
    extraAttributes: [],
  };
  const types = new Set(items.map((it) => it.type));
  if (types.has(ITEM_POINT10) || types.has(ITEM_POINT14)) {
    cols.intensity = allocF64(n);
    cols.returnNumber = allocF64(n);
    cols.numberOfReturns = allocF64(n);
    cols.scanDirectionFlag = allocF64(n);
    cols.edgeOfFlightLine = allocF64(n);
    cols.classification = allocF64(n);
    cols.scanAngle = allocF64(n);
    cols.userData = allocF64(n);
    cols.pointSourceId = allocF64(n);
  }
  if (types.has(ITEM_GPSTIME11) || types.has(ITEM_POINT14)) cols.gpsTime = allocF64(n);
  if (types.has(ITEM_RGB12) || types.has(ITEM_RGB14) || types.has(ITEM_RGBNIR14)) cols.color = allocF64(n * 3);
  if (types.has(ITEM_RGBNIR14)) cols.nir = allocF64(n);
  if (types.has(ITEM_WAVEPACKET13) || types.has(ITEM_WAVEPACKET14)) {
    cols.wavepacket = {
      index: allocF64(n),
      offset: allocF64(n),
      packetSize: allocF64(n),
      returnPoint: allocF64(n),
      x: allocF64(n),
      y: allocF64(n),
      z: allocF64(n),
    };
  }
  if (types.has(ITEM_BYTE) || types.has(ITEM_BYTE14)) {
    const byteItem = items.find((it) => it.type === ITEM_BYTE || it.type === ITEM_BYTE14)!;
    if (layout.extraAttributes.length > 0) {
      for (const spec of layout.extraAttributes) {
        cols.extraAttributes.push({
          name: spec.name,
          components: spec.components,
          values: allocF64(n * spec.components),
        });
      }
    } else {
      cols.extraAttributes.push({
        name: 'extraBytes',
        components: byteItem.size,
        values: allocF64(n * byteItem.size),
      });
    }
  }
  return cols;
}

interface BuiltItem {
  desc: { type: number; size: number; version: number };
  plain?: ItemReader;
  layered?: LayeredItemReader;
}

function buildItems(desc: LaszipDescription, dec: ArithmeticDecoder): BuiltItem[] {
  const built: BuiltItem[] = [];
  for (const item of desc.items) {
    const b: BuiltItem = { desc: item };
    switch (item.type) {
      case ITEM_POINT10:
        if (item.version === 2) b.plain = new Point10ReaderV2(dec);
        else if (item.version === 1) b.plain = new Point10ReaderV1(dec);
        break;
      case ITEM_GPSTIME11:
        if (item.version === 2) b.plain = new GpsTimeReaderV2(dec);
        else if (item.version === 1) b.plain = new GpsTimeReaderV1(dec);
        break;
      case ITEM_RGB12:
        if (item.version === 2) b.plain = new RgbReaderV2(dec);
        else if (item.version === 1) b.plain = new RgbReaderV1(dec);
        break;
      case ITEM_WAVEPACKET13:
        if (item.version === 1 || item.version === 2) b.plain = new WavepacketReaderV1(dec);
        break;
      case ITEM_BYTE:
        if (item.version === 2) b.plain = new ByteReaderV2(dec, item.size);
        else if (item.version === 1) b.plain = new ByteReaderV1(dec, item.size);
        break;
      case ITEM_POINT14:
        if (item.version === 3) b.layered = new Point14Reader();
        break;
      case ITEM_RGB14:
        if (item.version === 3) b.layered = new Rgb14Reader();
        break;
      case ITEM_RGBNIR14:
        if (item.version === 3) b.layered = new RgbNir14Reader();
        break;
      case ITEM_WAVEPACKET14:
        if (item.version === 3) b.layered = new Wavepacket14Reader();
        break;
      case ITEM_BYTE14:
        if (item.version === 3) b.layered = new Byte14Reader(item.size);
        break;
      default:
        break;
    }
    if (!b.plain && !b.layered) {
      throw new LazDecodeError(
        `unsupported LASzip item type ${item.type} version ${item.version}`,
      );
    }
    built.push(b);
  }
  return built;
}

/**
 * Decompress the LAZ point data of one file.
 *
 * `bytes` is the whole file; `pointDataOffset` is the LAS
 * header's offset to point data. Throws LazDecodeError on
 * any structural problem.
 */
export function decompressLaz(
  bytes: Uint8Array,
  pointDataOffset: number,
  desc: LaszipDescription,
  layout: LazPointLayout,
): LasPointColumns {
  if (desc.coder !== 0) {
    throw new LazDecodeError(`unsupported LASzip coder ${desc.coder}`);
  }
  const layered = desc.compressor === 3;
  const chunked = desc.compressor === 2 || layered;
  if (!chunked && desc.compressor !== 1) {
    throw new LazDecodeError(`unsupported LASzip compressor ${desc.compressor}`);
  }
  const totalSize = desc.items.reduce((s, it) => s + it.size, 0);
  if (totalSize !== layout.recordLength) {
    throw new LazDecodeError(
      `LASzip item sizes (${totalSize}) do not add up to the point record length (${layout.recordLength})`,
    );
  }
  const cols = allocateColumns(layout, desc.items);
  const total = layout.pointCount;
  if (total === 0) return cols;

  const src = new ByteReader(bytes, pointDataOffset, bytes.length);
  const dec = new ArithmeticDecoder();
  const items = buildItems(desc, dec);
  const shared: SharedContext = { value: 0 };

  // Chunk table (chunked forms only)
  let chunkStarts: number[] | null = null;
  let chunkCounts: number[] | null = null;
  let nominalChunkSize = desc.chunkSize;
  if (chunked) {
    const tablePos = src.i64le();
    const chunksStart = src.pos;
    if (tablePos === -1n) {
      // the table start is stored in the last 8 bytes
      const tail = new ByteReader(bytes, bytes.length - 8, bytes.length);
      const p = tail.i64le();
      if (p > 0n) {
        const parsed = parseChunkTable(bytes, Number(p), chunksStart);
        if (parsed) {
          chunkStarts = parsed.starts;
          chunkCounts = parsed.counts;
        }
      }
    } else if (tablePos !== BigInt(chunksStart)) {
      const parsed = parseChunkTable(bytes, Number(tablePos), chunksStart);
      if (parsed) {
        chunkStarts = parsed.starts;
        chunkCounts = parsed.counts;
      }
    }
    if (nominalChunkSize === 0 || nominalChunkSize === 0xffffffff) {
      nominalChunkSize = 0; // adaptive / unknown: rely on table or read to end
    }
  }

  function parseChunkTable(
    data: Uint8Array,
    tableStart: number,
    chunksStartPos: number,
  ): { starts: number[]; counts: number[] | null } | null {
    try {
      const ts = new ByteReader(data, tableStart, data.length);
      const version = ts.u32le();
      if (version !== 0) return null;
      const numberChunks = ts.u32le();
      const tdec = new ArithmeticDecoder();
      tdec.init(ts);
      const ic = new IntegerCompressor(tdec, 32, 2);
      ic.initDecompressor();
      const adaptive = desc.chunkSize === 0xffffffff || desc.chunkSize === 0;
      const starts: number[] = [chunksStartPos];
      const totals: number[] = [0];
      for (let i = 1; i <= numberChunks; i++) {
        if (adaptive) {
          totals.push(ic.decompress(i > 1 ? totals[i - 1] : 0, 0));
        }
        const prevStart = i > 1 ? starts[i - 1] : 0;
        starts.push(ic.decompress(prevStart, 1));
      }
      // cumulative sums
      const counts: number[] | null = adaptive ? [] : null;
      for (let i = 1; i <= numberChunks; i++) {
        starts[i] += starts[i - 1];
        if (adaptive) {
          totals[i] += totals[i - 1];
          counts!.push(totals[i] - totals[i - 1]);
        }
      }
      return { starts, counts };
    } catch {
      return null;
    }
  }

  let pointIndex = 0;
  let chunkIndex = 0;
  while (pointIndex < total) {
    if (chunkStarts && chunkIndex < chunkStarts.length) {
      const expected = chunkStarts[chunkIndex];
      if (src.pos !== expected) {
        if (chunkIndex === 0 && src.pos < expected) src.seek(expected);
        else if (chunkIndex > 0) {
          throw new LazDecodeError(`LAZ chunk ${chunkIndex} starts at ${src.pos}, table says ${expected}`);
        }
      }
    }
    let inChunk: number;
    if (chunkCounts && chunkIndex < chunkCounts.length) inChunk = chunkCounts[chunkIndex];
    else if (nominalChunkSize > 0) inChunk = nominalChunkSize;
    else inChunk = total - pointIndex;
    inChunk = Math.min(inChunk, total - pointIndex);

    // first point of the chunk is stored raw
    const rawRecord = src.readRaw(layout.recordLength);
    let off = 0;
    const rawParts: Uint8Array[] = [];
    for (const b of items) {
      rawParts.push(rawRecord.subarray(off, off + b.desc.size));
      off += b.desc.size;
    }
    emitRawRecordParts(items.map((b) => b.desc), rawParts, cols, pointIndex, layout);
    pointIndex++;

    {
      if (layered) {
        // u32 point count of the chunk, then the layer sizes
        src.u32le();
        for (const b of items) b.layered!.chunkSizes(src);
        for (let k = 0; k < items.length; k++) {
          items[k].layered!.initLayered(rawParts[k], src, shared);
        }
      } else {
        for (let k = 0; k < items.length; k++) items[k].plain!.init(rawParts[k]);
        dec.init(src);
      }
      for (let p = 1; p < inChunk && pointIndex < total; p++) {
        for (const b of items) {
          if (b.layered) b.layered.readNext(shared);
          else b.plain!.readNext();
        }
        for (const b of items) {
          if (b.layered) b.layered.emit(cols, pointIndex, layout);
          else b.plain!.emit(cols, pointIndex, layout);
        }
        pointIndex++;
      }
    }
    chunkIndex++;
  }
  return cols;
}

// ---------------------------------------------------------------------------
// Uncompressed LAS reading (same columnar output)
// ---------------------------------------------------------------------------

export interface LasItemDesc {
  type: number;
  size: number;
  version: number;
}

/** The standard LASzip item list for a LAS point format,
 *  with a BYTE item appended for any Extra Bytes tail. */
export function standardLasItems(pointFormat: number, recordLength: number): LasItemDesc[] {
  const P10: LasItemDesc = { type: ITEM_POINT10, size: 20, version: 2 };
  const GPS: LasItemDesc = { type: ITEM_GPSTIME11, size: 8, version: 2 };
  const RGB: LasItemDesc = { type: ITEM_RGB12, size: 6, version: 2 };
  const WAVE: LasItemDesc = { type: ITEM_WAVEPACKET13, size: 29, version: 1 };
  const P14: LasItemDesc = { type: ITEM_POINT14, size: 30, version: 3 };
  const RGB14: LasItemDesc = { type: ITEM_RGB14, size: 6, version: 3 };
  const RGBNIR14: LasItemDesc = { type: ITEM_RGBNIR14, size: 8, version: 3 };
  const WAVE14: LasItemDesc = { type: ITEM_WAVEPACKET14, size: 29, version: 3 };
  let items: LasItemDesc[];
  switch (pointFormat) {
    case 0: items = [P10]; break;
    case 1: items = [P10, GPS]; break;
    case 2: items = [P10, RGB]; break;
    case 3: items = [P10, GPS, RGB]; break;
    case 4: items = [P10, GPS, WAVE]; break;
    case 5: items = [P10, GPS, RGB, WAVE]; break;
    case 6: items = [P14]; break;
    case 7: items = [P14, RGB14]; break;
    case 8: items = [P14, RGBNIR14]; break;
    case 9: items = [P14, WAVE14]; break;
    case 10: items = [P14, RGBNIR14, WAVE14]; break;
    default: throw new LazDecodeError(`unsupported LAS point format ${pointFormat}`);
  }
  const used = items.reduce((s, it) => s + it.size, 0);
  if (recordLength > used) {
    items = [...items, { type: ITEM_BYTE, size: recordLength - used, version: 2 }];
  } else if (recordLength < used) {
    throw new LazDecodeError(
      `point record length ${recordLength} is smaller than the format's ${used} bytes`,
    );
  }
  return items;
}

/** Emit one raw point record (already split into item parts)
 *  into the columns. Shared by the LAZ chunk loop (first
 *  point of each chunk) and the uncompressed LAS reader. */
export function emitRawRecordParts(
  items: LasItemDesc[],
  parts: Uint8Array[],
  cols: LasPointColumns,
  i: number,
  layout: LazPointLayout,
): void {
  for (let k = 0; k < items.length; k++) {
    const raw = parts[k];
    switch (items[k].type) {
      case ITEM_POINT10:
        point10RawEmit(raw, cols, i, layout);
        break;
      case ITEM_GPSTIME11:
        gpsRawEmit(raw, cols, i);
        break;
      case ITEM_RGB12:
      case ITEM_RGB14:
        rgbRawEmit(raw, cols, i);
        break;
      case ITEM_RGBNIR14:
        rgbNirRawEmit(raw, cols, i);
        break;
      case ITEM_WAVEPACKET13:
      case ITEM_WAVEPACKET14:
        wavepacketRawEmit(raw, cols, i);
        break;
      case ITEM_POINT14:
        point14FieldsEmit(parsePoint14Raw(raw), cols, i, layout);
        break;
      case ITEM_BYTE:
      case ITEM_BYTE14:
        emitExtraBytes(cols, i, layout, raw);
        break;
      default:
        throw new LazDecodeError(`no raw reader for LASzip item type ${items[k].type}`);
    }
  }
}

/** Read an uncompressed LAS point data section into columns. */
export function readRawLasPoints(
  bytes: Uint8Array,
  pointDataOffset: number,
  items: LasItemDesc[],
  layout: LazPointLayout,
): LasPointColumns {
  const cols = allocateColumns(layout, items);
  const src = new ByteReader(bytes, pointDataOffset, bytes.length);
  for (let i = 0; i < layout.pointCount; i++) {
    const record = src.readRaw(layout.recordLength);
    const parts: Uint8Array[] = [];
    let off = 0;
    for (const it of items) {
      parts.push(record.subarray(off, off + it.size));
      off += it.size;
    }
    emitRawRecordParts(items, parts, cols, i, layout);
  }
  return cols;
}
