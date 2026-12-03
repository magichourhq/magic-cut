import { forwardRef, type ImgHTMLAttributes } from "react";

type LocalImageProps = Omit<ImgHTMLAttributes<HTMLImageElement>, "src"> & {
	src: string | { src: string; width?: number; height?: number };
	fill?: boolean;
	priority?: boolean;
	unoptimized?: boolean;
	quality?: number;
	loader?: unknown;
	placeholder?: string;
	blurDataURL?: string;
};

const Image = forwardRef<HTMLImageElement, LocalImageProps>(function Image(
	{
		src,
		fill,
		priority,
		unoptimized: _unoptimized,
		quality: _quality,
		loader: _loader,
		placeholder: _placeholder,
		blurDataURL: _blurDataURL,
		style,
		...props
	},
	ref,
) {
	return (
		<img
			{...props}
			ref={ref}
			src={typeof src === "string" ? src : src.src}
			loading={priority ? "eager" : props.loading}
			style={
				fill
					? {
							position: "absolute",
							inset: 0,
							width: "100%",
							height: "100%",
							...style,
						}
					: style
			}
		/>
	);
});

export default Image;
