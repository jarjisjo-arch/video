package com.bookden.reader;

import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.zip.DataFormatException;
import java.util.zip.Deflater;
import java.util.zip.Inflater;

/**
 * Keeps a line of speech small. AAC, with the phone's own encoder: about 7 KB for a second, a tenth of the plain
 * sound. The first line made is unpacked again and compared; on a phone whose encoder or decoder gets it wrong,
 * lines are kept as plain sound, squeezed without loss (several times larger, always right).
 */
final class SpeechCodec {

    static final int PLAIN = 0;
    static final int AAC = 1;
    private static final int RATE = NaturalVoice.RATE;
    private static final int BIT_RATE = 56000;
    private static final String MIME = "audio/mp4a-latm";
    // AAC-LC, 24 kHz, one channel (the AudioSpecificConfig an MP4 file would carry)
    private static final byte[] CONFIG = {0x13, 0x08};

    static final class Packed {
        final byte[] data;
        final int codec;

        Packed(byte[] data, int codec) {
            this.data = data;
            this.codec = codec;
        }
    }

    private SpeechCodec() {}

    private static int trusted; // 0: not tried yet, 1: AAC works here, -1: it doesn't
    private static int delay; // the silence this phone's encoder puts before a line, in samples
    static String trouble; // why AAC isn't used, for the log

    static synchronized Packed encode(float[] samples) {
        if (trusted >= 0) {
            try {
                byte[] aac = encodeAac(samples);
                if (trusted == 0) {
                    int loud = loudest(samples);
                    if (loud < 0) return new Packed(squeeze(samples), PLAIN); // too quiet or short to judge by
                    delay = lag(samples, decodeAac(aac, 0, samples.length + 8192), loud);
                    if (delay < 0) throw new IllegalStateException("sounds different");
                    trusted = 1;
                }
                byte[] data = new byte[aac.length + 2];
                data[0] = (byte) (delay >> 8);
                data[1] = (byte) delay;
                System.arraycopy(aac, 0, data, 2, aac.length);
                return new Packed(data, AAC);
            } catch (Exception | LinkageError e) {
                trusted = -1;
                trouble = String.valueOf(e);
            }
        }
        return new Packed(squeeze(samples), PLAIN);
    }

    static float[] decode(byte[] data, int codec, int samples) throws Exception {
        if (codec != AAC) return unsqueeze(data, samples);
        int skip = (data[0] & 0xFF) << 8 | data[1] & 0xFF;
        float[] all = decodeAac(data, 2, samples + skip);
        float[] out = new float[samples];
        System.arraycopy(all, skip, out, 0, Math.min(samples, all.length - skip));
        return out;
    }

    // ---- the first line, compared ------------------------------------------------------------------

    private static final int WINDOW = 4096;

    /** Where the loudest stretch of a line starts; -1 when none is loud enough to compare by. */
    static int loudest(float[] a) {
        int at = -1;
        double best = 0.02 * 0.02 * WINDOW;
        for (int i = 0; i + WINDOW <= a.length; i += WINDOW / 4) {
            double e = 0;
            for (int k = i; k < i + WINDOW; k++) e += a[k] * a[k];
            if (e > best) {
                best = e;
                at = i;
            }
        }
        return at;
    }

    /** How much later than in a the same sound comes in b, in samples; -1 when it isn't the same sound. */
    static int lag(float[] a, float[] b, int at) {
        double bestFit = 0;
        int best = -1;
        for (int lag = 0; lag <= 6144 && at + lag + WINDOW <= b.length; lag++) {
            double ab = 0;
            double aa = 0;
            double bb = 0;
            for (int k = 0; k < WINDOW; k += 2) {
                double x = a[at + k];
                double y = b[at + lag + k];
                ab += x * y;
                aa += x * x;
                bb += y * y;
            }
            double fit = ab / Math.sqrt(aa * bb + 1e-12);
            if (fit > bestFit) {
                bestFit = fit;
                best = lag;
            }
        }
        return bestFit > 0.8 ? best : -1;
    }

    // ---- AAC -------------------------------------------------------------------------------------

    // The encoder's output is a string of frames, each kept after its length (two bytes). They start with the
    // encoder's delay, a little silence, which is taken off when the line is unpacked.

    private static byte[] encodeAac(float[] samples) throws Exception {
        MediaCodec c = MediaCodec.createEncoderByType(MIME);
        try {
            MediaFormat f = MediaFormat.createAudioFormat(MIME, RATE, 1);
            f.setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC);
            f.setInteger(MediaFormat.KEY_BIT_RATE, BIT_RATE);
            f.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 8192);
            c.configure(f, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            c.start();
            ByteArrayOutputStream out = new ByteArrayOutputStream(samples.length / 3 + 64);
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            // a few frames of silence after the line push its end through the encoder
            int total = samples.length + 4096;
            int at = 0;
            boolean fed = false;
            long deadline = System.currentTimeMillis() + 20000;
            while (System.currentTimeMillis() < deadline) {
                if (!fed) {
                    int i = c.dequeueInputBuffer(5000);
                    if (i >= 0) {
                        ByteBuffer b = c.getInputBuffer(i);
                        b.clear();
                        b.order(ByteOrder.LITTLE_ENDIAN);
                        int n = Math.min(total - at, b.remaining() / 2);
                        for (int k = 0; k < n; k++) {
                            float s = at + k < samples.length ? samples[at + k] : 0;
                            b.putShort((short) Math.max(-32768, Math.min(32767, Math.round(s * 32767))));
                        }
                        long us = at * 1000000L / RATE;
                        at += n;
                        fed = at >= total;
                        c.queueInputBuffer(i, 0, n * 2, us, fed ? MediaCodec.BUFFER_FLAG_END_OF_STREAM : 0);
                    }
                }
                int o = c.dequeueOutputBuffer(info, 5000);
                if (o < 0) continue;
                if (info.size > 0 && (info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0) {
                    if (info.size > 0xFFFF) throw new IllegalStateException("frame too large");
                    ByteBuffer b = c.getOutputBuffer(o);
                    b.position(info.offset);
                    byte[] frame = new byte[info.size];
                    b.get(frame);
                    out.write(frame.length >> 8);
                    out.write(frame.length & 0xFF);
                    out.write(frame, 0, frame.length);
                }
                c.releaseOutputBuffer(o, false);
                if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) return out.toByteArray();
            }
            throw new IllegalStateException("the encoder didn't finish");
        } finally {
            try {
                c.stop();
            } catch (IllegalStateException ignored) {}
            c.release();
        }
    }

    private static float[] decodeAac(byte[] data, int start, int want) throws Exception {
        MediaCodec c = MediaCodec.createDecoderByType(MIME);
        try {
            MediaFormat f = MediaFormat.createAudioFormat(MIME, RATE, 1);
            f.setByteBuffer("csd-0", ByteBuffer.wrap(CONFIG));
            c.configure(f, null, null, 0);
            c.start();
            float[] pcm = new float[want];
            int got = 0;
            int channels = 1;
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            int at = start;
            int frame = 0;
            boolean fed = false;
            long deadline = System.currentTimeMillis() + 20000;
            while (System.currentTimeMillis() < deadline) {
                if (!fed) {
                    int i = c.dequeueInputBuffer(5000);
                    if (i >= 0) {
                        if (at + 2 > data.length) {
                            c.queueInputBuffer(i, 0, 0, frame * 1024L * 1000000L / RATE, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                            fed = true;
                        } else {
                            int n = (data[at] & 0xFF) << 8 | (data[at + 1] & 0xFF);
                            ByteBuffer b = c.getInputBuffer(i);
                            b.clear();
                            b.put(data, at + 2, n);
                            c.queueInputBuffer(i, 0, n, frame * 1024L * 1000000L / RATE, 0);
                            at += 2 + n;
                            frame++;
                        }
                    }
                }
                int o = c.dequeueOutputBuffer(info, 5000);
                if (o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    MediaFormat now = c.getOutputFormat();
                    if (now.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) channels = Math.max(1, now.getInteger(MediaFormat.KEY_CHANNEL_COUNT));
                    if (now.containsKey(MediaFormat.KEY_SAMPLE_RATE) && now.getInteger(MediaFormat.KEY_SAMPLE_RATE) != RATE) throw new IllegalStateException("another sample rate");
                }
                if (o < 0) continue;
                if (info.size > 0) {
                    ByteBuffer b = c.getOutputBuffer(o);
                    b.position(info.offset);
                    b.limit(info.offset + info.size);
                    b.order(ByteOrder.LITTLE_ENDIAN);
                    while (b.remaining() >= 2 * channels) {
                        float s = b.getShort() / 32768f;
                        for (int k = 1; k < channels; k++) b.getShort();
                        if (got < pcm.length) pcm[got++] = s;
                    }
                }
                c.releaseOutputBuffer(o, false);
                if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) return pcm;
            }
            throw new IllegalStateException("the decoder didn't finish");
        } finally {
            try {
                c.stop();
            } catch (IllegalStateException ignored) {}
            c.release();
        }
    }

    // ---- plain sound, without loss ---------------------------------------------------------------------

    static byte[] squeeze(float[] samples) {
        byte[] raw = new byte[samples.length * 2];
        int prev = 0;
        int half = samples.length;
        for (int i = 0; i < samples.length; i++) {
            int s = Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767)));
            int d = (short) (s - prev); // differences are small, and squeeze better with their high bytes together
            prev = s;
            raw[i] = (byte) (d >> 8);
            raw[half + i] = (byte) d;
        }
        Deflater z = new Deflater(5);
        z.setInput(raw);
        z.finish();
        ByteArrayOutputStream out = new ByteArrayOutputStream(raw.length / 2 + 64);
        byte[] buf = new byte[16384];
        while (!z.finished()) out.write(buf, 0, z.deflate(buf));
        z.end();
        return out.toByteArray();
    }

    static float[] unsqueeze(byte[] data, int samples) throws DataFormatException {
        byte[] raw = new byte[samples * 2];
        Inflater z = new Inflater();
        z.setInput(data);
        int n = 0;
        while (n < raw.length && !z.finished()) {
            int k = z.inflate(raw, n, raw.length - n);
            if (k == 0 && (z.needsInput() || z.needsDictionary())) break;
            n += k;
        }
        z.end();
        if (n < raw.length) throw new DataFormatException("cut short");
        float[] out = new float[samples];
        int prev = 0;
        for (int i = 0; i < samples; i++) {
            prev = (short) (prev + (raw[i] << 8 | raw[samples + i] & 0xFF));
            out[i] = prev / 32767f;
        }
        return out;
    }
}
