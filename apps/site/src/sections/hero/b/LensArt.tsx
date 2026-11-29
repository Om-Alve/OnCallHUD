import { type MotionValue, motion, useTransform } from "motion/react";
import { LensView, type SampleName, samplePages } from "../../../lens";
import { crop, display, front, lensMask, place, stageStyle } from "./geometry";

const ease = [0.16, 1, 0.3, 1] as const;

interface LensArtProps {
  names: readonly SampleName[];
  current: SampleName;
  reduce: boolean;
  /** The pointer across the hero, -1 to 1 on each axis; 0 when it is still or absent. */
  px: MotionValue<number>;
  py: MotionValue<number>;
}

const maskStyle = {
  maskImage: `url(${lensMask})`,
  WebkitMaskImage: `url(${lensMask})`,
  maskSize: "100% 100%",
  WebkitMaskSize: "100% 100%",
} as const;

/**
 * The G2 seen from a hand's width away: the front render, its left lens tinted like glass, and
 * the plugin's own display lit inside it. Every layer is placed in the render's pixels.
 */
export function LensArt({ names, current, reduce, px, py }: LensArtProps) {
  const frameX = useTransform(px, (v) => v * -4);
  const frameY = useTransform(py, (v) => v * -3);
  const lightX = useTransform(px, (v) => v * 7);
  const lightY = useTransform(py, (v) => v * 5);

  return (
    <motion.div
      className="absolute"
      style={{ ...stageStyle, x: frameX, y: frameY }}
      initial={reduce ? false : { opacity: 0, scale: 1.04 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 1.4, ease }}
    >
      {/* A soft pool of neutral light behind the glasses, so the dark frame has a silhouette. */}
      <div
        aria-hidden
        className="absolute aspect-square w-[62%] -translate-x-1/2 -translate-y-1/2 rounded-full"
        style={{
          left: "27%",
          top: "52%",
          background:
            "radial-gradient(closest-side, rgb(170 190 178 / 0.13), rgb(170 190 178 / 0.05) 55%, transparent)",
        }}
      />

      <img
        src={crop.src}
        srcSet={crop.srcSet}
        sizes="(min-width: 1024px) 76vw, 168vw"
        width={crop.width}
        height={crop.height}
        alt={front.alt}
        fetchPriority="high"
        style={place({ x: 0, y: 0, width: crop.width, height: crop.height })}
        className="absolute block select-none brightness-[1.45] contrast-[1.06] [mask-image:linear-gradient(to_right,transparent_13%,rgb(0_0_0/0.3)_21%,black_31%)]"
        draggable={false}
      />

      {/* The glass: a dark tint over what is behind it, darker at the rim, with one faint sheen. */}
      <div aria-hidden className="absolute" style={{ ...place(front.lensLeft), ...maskStyle }}>
        <div className="absolute inset-0 bg-[rgb(3_6_4/0.58)]" />
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_62%_58%_at_55%_56%,transparent_55%,rgb(0_0_0/0.4))]" />
        <div className="absolute inset-0 bg-[linear-gradient(122deg,rgb(255_255_255/0.08)_0%,rgb(255_255_255/0.025)_26%,transparent_40%,transparent_78%,rgb(255_255_255/0.035)_100%)]" />
      </div>

      <motion.div
        className="absolute mix-blend-screen"
        style={{ ...place(display), x: lightX, y: lightY }}
        initial={reduce ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.5, ease: "easeOut", delay: 0.9 }}
      >
        <div className="grid">
          {names.map((name) => {
            const shown = name === current;
            return (
              <motion.div
                key={name}
                aria-hidden={!shown}
                className="col-start-1 row-start-1"
                initial={false}
                animate={{ opacity: shown ? 1 : 0 }}
                transition={{ duration: 0.35, ease: "easeOut" }}
              >
                <LensView page={samplePages[name]} />
              </motion.div>
            );
          })}
        </div>
      </motion.div>
    </motion.div>
  );
}
