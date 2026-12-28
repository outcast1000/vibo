import { useEffect, useRef, useState } from "react";
import { isSlideCapped, isVectorImage, kenBurnsMove, NOW_PLAYING_MAX_UPSCALE, type PixelSize } from "../utils/nowPlayingArt";

interface NowPlayingSlideImageProps {
  /** Ready `<img src>`. One instance shows one picture: the crossfade mounts a
      new one per layer, so the measured size never belongs to another image. */
  src: string;
  /** `fill`: the slide is the whole view. `framed`: it sits in the art frame. */
  layout: "fill" | "framed";
  /** A gallery photo gets the upward crop; the track's own art doesn't. */
  photo: boolean;
  /** The picture has loaded, or failed to: the crossfade may start. */
  onReady?: () => void;
  onError?: () => void;
}

/**
 * One Now Playing slide, never drawn at more than `NOW_PLAYING_MAX_UPSCALE`
 * times its natural size. The limit itself is plain CSS (`max-width` /
 * `max-height` on a centred, cropped-to-cover image), so it holds through any
 * resize without waiting for React. Measuring the box only decides whether the
 * picture falls short of it, and so needs its blurred copy behind it and has
 * to hold still (the camera move would show the picture's own edges).
 *
 * The natural size is only known after load, so the image is hidden until then
 * rather than appearing stretched and shrinking a frame later.
 */
export function NowPlayingSlideImage({ src, layout, photo, onReady, onError }: NowPlayingSlideImageProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<PixelSize | null>(null);
  const [natural, setNatural] = useState<PixelSize | null>(null);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      setBox({ width: el.clientWidth, height: el.clientHeight });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const limited = natural !== null && natural.width > 0 && natural.height > 0 && !isVectorImage(src);
  const capped = limited && box !== null && isSlideCapped(natural, box);
  const ready = natural !== null && box !== null;

  const fill = layout === "fill";
  const className = [
    fill ? "np-fill-img" : "np-art",
    photo && (fill ? "np-fill-img--photo" : "np-art--photo"),
    fill && ready && !capped && `np-fill-img--kb-${kenBurnsMove(src)}`,
    capped && "np-slide-img--capped",
    !ready && "np-slide-img--loading",
  ].filter(Boolean).join(" ");

  return (
    <div className="np-slide" ref={boxRef}>
      {capped && <div className="np-backdrop" style={{ backgroundImage: `url("${src}")` }} />}
      <img
        className={className}
        style={limited ? {
          maxWidth: natural.width * NOW_PLAYING_MAX_UPSCALE,
          maxHeight: natural.height * NOW_PLAYING_MAX_UPSCALE,
        } : undefined}
        src={src}
        alt=""
        onLoad={(e) => {
          setNatural({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight });
          onReady?.();
        }}
        onError={() => {
          onReady?.();
          onError?.();
        }}
      />
    </div>
  );
}
