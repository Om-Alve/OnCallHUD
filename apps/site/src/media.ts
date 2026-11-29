/**
 * Every image the site shows, with its true size. The files are under `public/media/`.
 */
export interface MediaImage {
  /** The public path, such as "/media/even/g2-front.webp"; "" while the file is missing. */
  src: string;
  width: number;
  height: number;
  alt: string;
}

/** A rectangle in the pixels of the image it belongs to. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FrontRender extends MediaImage {
  /** The opening of the lens on the left of the image, and of the one on the right. */
  lensLeft: Rect;
  lensRight: Rect;
  /** Where the display sits inside one lens: a 2:1 rectangle. */
  hud: Rect;
  /** The lens `hud` is in, as seen in the image. */
  hudLens: "left" | "right";
}

export interface Media {
  /** Even Realities' own renders of the G2 glasses and the R1 ring. */
  even: {
    g2Front: FrontRender;
    r1Ring: MediaImage;
    /** An X-ray view of the frame, with the display's projector by the lens. */
    displayModule: MediaImage;
  };
  film: {
    liveDemoPoster: MediaImage;
    animePoster: MediaImage;
    animeStills: MediaImage[];
  };
  brand: {
    mark: MediaImage;
  };
}

export const media: Media = {
  even: {
    g2Front: {
      src: "/media/even/g2-front.webp",
      width: 2092,
      height: 715,
      alt: "Even G2 smart glasses (Frame A, grey) seen from the front, temples folded",
      lensLeft: { x: 237, y: 82, width: 655, height: 560 },
      lensRight: { x: 1200, y: 82, width: 656, height: 560 },
      hud: { x: 432, y: 392, width: 330, height: 165 },
      hudLens: "left",
    },
    r1Ring: {
      src: "/media/even/r1-ring.webp",
      width: 951,
      height: 1146,
      alt: "Even R1 smart ring at an angle",
    },
    displayModule: {
      src: "/media/even/g2-display-module.webp",
      width: 2400,
      height: 1714,
      alt: "X-ray view of the Even G2 frame with the glowing green display projector by the lens",
    },
  },
  film: {
    liveDemoPoster: {
      src: "/media/film/live-demo-poster.webp",
      width: 1280,
      height: 720,
      alt: "The live demo of OnCall HUD",
    },
    animePoster: {
      src: "/media/film/anime-poster.webp",
      width: 1280,
      height: 720,
      alt: "Belay On, the OnCall HUD anime short",
    },
    animeStills: [
      {
        src: "/media/film/anime-still-1.webp",
        width: 1600,
        height: 900,
        alt: "Wide shot of a climbing gym: Rahul high on the wall, Mira belaying from below",
      },
      {
        src: "/media/film/anime-still-2.webp",
        width: 1600,
        height: 900,
        alt: "Mid-climb, a green P1 Sentry alert for checkout-api appears over Rahul's view",
      },
      {
        src: "/media/film/anime-still-3.webp",
        width: 1600,
        height: 900,
        alt: "Close-up of Rahul on the wall in his G2 glasses, glancing at the alert",
      },
      {
        src: "/media/film/anime-still-4.webp",
        width: 1600,
        height: 900,
        alt: "Rahul's view: hands on the holds, ring on his finger, holding to confirm the merge",
      },
      {
        src: "/media/film/anime-still-5.webp",
        width: 1600,
        height: 900,
        alt: "The HUD reads Resolved: PR #42 merged in 1 min 2 s as Rahul keeps climbing",
      },
    ],
  },
  brand: {
    mark: {
      src: "/media/brand/logo-mark-transparent.png",
      width: 768,
      height: 768,
      alt: "OnCall HUD",
    },
  },
};
