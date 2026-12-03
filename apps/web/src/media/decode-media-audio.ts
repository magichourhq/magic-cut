import {
	ALL_FORMATS,
	AudioBufferSink,
	BlobSource,
	Input,
	type WrappedAudioBuffer,
} from "mediabunny";

export async function decodeMediaAudioBuffer({
	file,
	sampleRate,
}: {
	file: File;
	sampleRate: number;
}): Promise<AudioBuffer | null> {
	const input = new Input({
		source: new BlobSource(file),
		formats: ALL_FORMATS,
	});
	try {
		const track = await input.getPrimaryAudioTrack();
		if (!track) return null;
		const chunks: WrappedAudioBuffer[] = [];
		let endTime = 0;
		let channels = 1;
		for await (const chunk of new AudioBufferSink(track).buffers()) {
			chunks.push(chunk);
			endTime = Math.max(endTime, chunk.timestamp + chunk.buffer.duration);
			channels = Math.min(2, Math.max(channels, chunk.buffer.numberOfChannels));
		}
		if (endTime <= 0) return null;
		const context = new OfflineAudioContext(
			channels,
			Math.ceil(endTime * sampleRate),
			sampleRate,
		);
		for (const { buffer, timestamp } of chunks) {
			const offset = Math.max(0, -timestamp);
			if (offset >= buffer.duration) continue;
			const source = context.createBufferSource();
			source.buffer = buffer;
			source.connect(context.destination);
			source.start(Math.max(0, timestamp), offset);
		}
		return await context.startRendering();
	} finally {
		input.dispose();
	}
}
