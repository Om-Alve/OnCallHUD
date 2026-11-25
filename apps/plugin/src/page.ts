export interface Box {
  id: number;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  captures: boolean;
}

export interface Frame {
  borderWidth: number;
  borderColor: number;
  borderRadius: number;
  padding: number;
}

/** Text brightness on the lens, 0 (dimmest, still visible) to 4 (full). */
export type Brightness = 0 | 1 | 2 | 3 | 4;

export interface TextContainer extends Box {
  kind: "text";
  content: string;
  brightness: Brightness;
  frame?: Frame;
}

export interface ListContainer extends Box {
  kind: "list";
  items: string[];
  frame?: Frame;
}

export interface ImageContainer extends Box {
  kind: "image";
  pixels: Uint8Array;
}

export type Container = TextContainer | ListContainer | ImageContainer;

export interface Page {
  screen: string;
  containers: Container[];
}

export function textContents(page: Page): string[] {
  return page.containers.flatMap((c) => (c.kind === "text" ? [c.content] : []));
}
