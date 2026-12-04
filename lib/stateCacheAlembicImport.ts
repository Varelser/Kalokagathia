/**
 * Alembic reader (GS-20 stage 2, leg F prerequisite): the
 * counterpart of the Ogawa writer in
 * lib/stateCacheAlembic.ts. The writer's scope note said
 * reading .abc was out of its stage's scope; the stage-2
 * registration (decision S2-2) fixes this reader's scope
 * as exactly what the writer writes — the frame structure
 * and the particle positions — read back from a Points
 * object.
 *
 * The container walk is the general Ogawa form (groups of
 * child references, the top bit marking data streams), and
 * the interpretation follows AbcCoreOgawa as the writer
 * implements it: an object is a group whose children are
 * its top compound property, its child objects, and a
 * headers stream (child object headers followed by two
 * 16-byte hashes); a compound property is a group whose
 * children are the child property groups plus a headers
 * stream of concatenated property headers; an array
 * property's group holds (data, dims) sample pairs for
 * samples [0..lastChangedIndex], each payload opening
 * with its 16-byte digest, and samples past the stored
 * range repeat the last stored one. Files written by Blender's
 * Alembic export follow the same schema and are read by
 * the same walk; the Points object is found by structure
 * (a `.geom` compound holding an array property `P`), not
 * by name, since a round trip through Blender may rename
 * the object.
 */

const DATA_FLAG = 1n << 63n;
const POD_FLOAT32 = 10;

export interface AlembicPointsReadResult {
  /** The Points object's name as stored. */
  objectName: string;
  frameCount: number;
  /** Sample time of each frame, from the time sampling
   *  the P property references. */
  times: number[];
  /** Particle count of each frame. */
  counts: number[];
  /** Positions of each frame, count x 3. */
  frames: Float32Array[];
}

interface OgawaReader {
  bytes: Uint8Array;
  view: DataView;
  groupRefs(offset: number): bigint[];
  dataBytes(ref: bigint): Uint8Array;
}

function makeReader(input: ArrayBuffer | Uint8Array): OgawaReader {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4]);
  if (magic !== 'Ogawa') throw new Error('Alembic: not an Ogawa file');
  return {
    bytes,
    view,
    groupRefs(offset: number): bigint[] {
      const count = Number(view.getBigUint64(offset, true));
      const refs: bigint[] = [];
      for (let i = 0; i < count; i++) {
        refs.push(view.getBigUint64(offset + 8 + i * 8, true));
      }
      return refs;
    },
    dataBytes(ref: bigint): Uint8Array {
      if (ref === DATA_FLAG) return new Uint8Array(0);
      const offset = Number(ref & ~DATA_FLAG);
      const size = Number(view.getBigUint64(offset, true));
      return bytes.slice(offset + 8, offset + 8 + size);
    },
  };
}

const textDecoder = new TextDecoder();

/** Bytes an unsigned int occupies under a size hint. */
const hintBytes = (hint: number): number => (hint === 0 ? 1 : hint === 1 ? 2 : 4);

function readHintUint(data: Uint8Array, pos: number, hint: number): number {
  let v = 0;
  const n = hintBytes(hint);
  for (let i = 0; i < n; i++) v += data[pos + i] * 2 ** (8 * i);
  return v;
}

interface ObjectHeader {
  name: string;
  metadata: string;
}

function parseObjectHeader(data: Uint8Array, pos: number): { header: ObjectHeader; next: number } {
  const nameLen = new DataView(data.buffer, data.byteOffset + pos, 4).getUint32(0, true);
  let p = pos + 4;
  const name = textDecoder.decode(data.slice(p, p + nameLen));
  p += nameLen;
  const metaIndex = data[p];
  p += 1;
  let metadata = '';
  if (metaIndex === 0xff) {
    const metaLen = new DataView(data.buffer, data.byteOffset + p, 4).getUint32(0, true);
    p += 4;
    metadata = textDecoder.decode(data.slice(p, p + metaLen));
    p += metaLen;
  }
  return { header: { name, metadata }, next: p };
}

interface PropertyHeader {
  name: string;
  metadata: string;
  /** 0 compound, 1 scalar, 2 array. */
  kind: 0 | 1 | 2;
  pod: number;
  extent: number;
  numSamples: number;
  firstChangedIndex: number;
  lastChangedIndex: number;
  timeSamplingIndex: number;
}

function parsePropertyHeader(data: Uint8Array, pos: number): { header: PropertyHeader; next: number } {
  const info = new DataView(data.buffer, data.byteOffset + pos, 4).getUint32(0, true);
  let p = pos + 4;
  const sizeHint = (info >> 2) & 0x3;
  const typeBits = info & 0x3;
  const metaIndex = (info >> 20) & 0xff;
  const readNameMeta = (): { name: string; metadata: string } => {
    const nameSize = readHintUint(data, p, sizeHint);
    p += hintBytes(sizeHint);
    const name = textDecoder.decode(data.slice(p, p + nameSize));
    p += nameSize;
    let metadata = '';
    if (metaIndex === 0xff) {
      const metaSize = readHintUint(data, p, sizeHint);
      p += hintBytes(sizeHint);
      metadata = textDecoder.decode(data.slice(p, p + metaSize));
      p += metaSize;
    }
    return { name, metadata };
  };
  if (typeBits === 0) {
    const { name, metadata } = readNameMeta();
    return {
      header: {
        name, metadata, kind: 0, pod: 0, extent: 0,
        numSamples: 0, firstChangedIndex: 0, lastChangedIndex: 0, timeSamplingIndex: 0,
      },
      next: p,
    };
  }
  const numSamples = readHintUint(data, p, sizeHint);
  p += hintBytes(sizeHint);
  let firstChangedIndex = 0;
  let lastChangedIndex = numSamples - 1;
  if (info & 0x0800) {
    firstChangedIndex = 0;
    lastChangedIndex = 0;
  } else if (info & 0x0200) {
    firstChangedIndex = readHintUint(data, p, sizeHint);
    p += hintBytes(sizeHint);
    lastChangedIndex = readHintUint(data, p, sizeHint);
    p += hintBytes(sizeHint);
  }
  let timeSamplingIndex = 0;
  if (info & 0x0100) {
    timeSamplingIndex = readHintUint(data, p, sizeHint);
    p += hintBytes(sizeHint);
  }
  const { name, metadata } = readNameMeta();
  return {
    header: {
      name,
      metadata,
      kind: typeBits === 1 ? 1 : 2,
      pod: (info >> 4) & 0xf,
      extent: (info >> 12) & 0xff,
      numSamples,
      firstChangedIndex,
      lastChangedIndex,
      timeSamplingIndex,
    },
    next: p,
  };
}

interface CompoundRead {
  properties: { header: PropertyHeader; groupRef: bigint }[];
}

function readCompound(reader: OgawaReader, groupRef: bigint): CompoundRead {
  if (groupRef === 0n) return { properties: [] };
  const refs = reader.groupRefs(Number(groupRef));
  if (refs.length === 0) return { properties: [] };
  const headersData = reader.dataBytes(refs[refs.length - 1]);
  const properties: { header: PropertyHeader; groupRef: bigint }[] = [];
  let pos = 0;
  for (let i = 0; i < refs.length - 1; i++) {
    const parsed = parsePropertyHeader(headersData, pos);
    pos = parsed.next;
    properties.push({ header: parsed.header, groupRef: refs[i] });
  }
  return { properties };
}

interface ObjectRead {
  compound: CompoundRead;
  children: { header: ObjectHeader; groupRef: bigint }[];
}

function readObject(reader: OgawaReader, groupRef: bigint): ObjectRead {
  const refs = reader.groupRefs(Number(groupRef));
  const headersData = reader.dataBytes(refs[refs.length - 1]);
  const children: { header: ObjectHeader; groupRef: bigint }[] = [];
  let pos = 0;
  // Child object headers run until the two trailing
  // 16-byte hashes (32 bytes) remain.
  for (let i = 1; i < refs.length - 1; i++) {
    const parsed = parseObjectHeader(headersData, pos);
    pos = parsed.next;
    children.push({ header: parsed.header, groupRef: refs[i] });
  }
  return { compound: readCompound(reader, refs[0]), children };
}

interface TimeSampling {
  timePerCycle: number;
  storedTimes: number[];
}

function readTimeSamplings(data: Uint8Array): TimeSampling[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const out: TimeSampling[] = [];
  let pos = 0;
  while (pos < data.length) {
    // Each entry: u32 sample count, f64 time per cycle,
    // u32 stored-time count, then the stored times.
    pos += 4;
    const timePerCycle = view.getFloat64(pos, true);
    pos += 8;
    const storedCount = view.getUint32(pos, true);
    pos += 4;
    const storedTimes: number[] = [];
    for (let i = 0; i < storedCount; i++) {
      storedTimes.push(view.getFloat64(pos, true));
      pos += 8;
    }
    out.push({ timePerCycle, storedTimes });
  }
  return out;
}

function readArraySamples(
  reader: OgawaReader,
  groupRef: bigint,
  header: PropertyHeader,
): { data: Uint8Array; count: number }[] {
  const refs = reader.groupRefs(Number(groupRef));
  const stored: { data: Uint8Array; count: number }[] = [];
  // The stored children always cover samples
  // [0..lastChangedIndex] from index 0 (the header's
  // firstChangedIndex marks the first change after the
  // initial sample; it is not an offset into the group).
  const storedExpected = header.lastChangedIndex + 1;
  const pairCount = Math.min(storedExpected, Math.floor(refs.length / 2));
  for (let i = 0; i < pairCount; i++) {
    // Every stored sample payload opens with its 16-byte
    // digest (the sample key the writer's sample map
    // prepends); the values follow it.
    const data = reader.dataBytes(refs[2 * i]).slice(16);
    const dimsRef = refs[2 * i + 1];
    let count = data.length / (4 * header.extent);
    if (dimsRef !== undefined && dimsRef !== DATA_FLAG) {
      const dims = reader.dataBytes(dimsRef);
      if (dims.length >= 8) {
        count = Number(new DataView(dims.buffer, dims.byteOffset, 8).getBigUint64(0, true));
      }
    }
    stored.push({ data, count });
  }
  if (stored.length === 0) throw new Error('Alembic: the P property holds no samples');
  const out: { data: Uint8Array; count: number }[] = [];
  for (let s = 0; s < header.numSamples; s++) {
    out.push(stored[Math.min(s, stored.length - 1)]);
  }
  return out;
}

export function parseAlembicPoints(input: ArrayBuffer | Uint8Array): AlembicPointsReadResult {
  const reader = makeReader(input);
  const rootOffset = Number(reader.view.getBigUint64(8, true));
  const rootRefs = reader.groupRefs(rootOffset);
  if (rootRefs.length < 6) throw new Error('Alembic: the archive root is short');
  const samplings = readTimeSamplings(reader.dataBytes(rootRefs[4]));

  // Depth-first over the object tree, looking for a
  // compound `.geom` holding an array property `P`.
  const visit = (groupRef: bigint, name: string): AlembicPointsReadResult | null => {
    const obj = readObject(reader, groupRef);
    const geom = obj.compound.properties.find((p) => p.header.name === '.geom' && p.header.kind === 0);
    if (geom) {
      const geomCompound = readCompound(reader, geom.groupRef);
      const pProp = geomCompound.properties.find((p) => p.header.name === 'P' && p.header.kind === 2);
      if (pProp) {
        if (pProp.header.pod !== POD_FLOAT32 || pProp.header.extent !== 3) {
          throw new Error(`Alembic: P is pod ${pProp.header.pod} extent ${pProp.header.extent}, expected float32 x3`);
        }
        const samples = readArraySamples(reader, pProp.groupRef, pProp.header);
        const ts = samplings[pProp.header.timeSamplingIndex] ?? { timePerCycle: 1, storedTimes: [0] };
        const times = samples.map((_, i) => (ts.storedTimes.length > i
          ? ts.storedTimes[i]
          : (ts.storedTimes[0] ?? 0) + i * ts.timePerCycle));
        return {
          objectName: name,
          frameCount: samples.length,
          times,
          counts: samples.map((s) => s.count),
          frames: samples.map((s) => new Float32Array(s.data.slice(0, s.count * 3 * 4).buffer)),
        };
      }
    }
    for (const child of obj.children) {
      const found = visit(child.groupRef, child.header.name);
      if (found) return found;
    }
    return null;
  };

  const found = visit(rootRefs[2], 'ABC');
  if (!found) throw new Error('Alembic: no Points object (a .geom compound holding P) in the archive');
  return found;
}
