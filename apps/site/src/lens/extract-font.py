#!/usr/bin/env python3
"""Extracts the lens font from the Even Hub simulator into font-data.ts.

The simulator (@evenrealities/evenhub-simulator 0.9.5, darwin-arm64 binary) draws the lens with
LVGL v9 and has its fonts compiled in as lv_font_fmt_txt tables (LV_FONT_FMT_TXT_LARGE, 4 bits a
pixel, class kerning). The label font is the lv_font_t at file offset 0x9f0710; it falls back to a
symbol face, a CJK face (which holds the geometric shapes and box drawing) and an emoji face.
Pointers in the binary are chained fixups whose low 32 bits are the file offset of the target.

  python3 extract-font.py <path to the evenhub-simulator binary> font-data.ts
"""
import base64, bisect, json, struct, sys
BIN=sys.argv[1]
d=open(BIN,'rb').read()
def ptr(off):
    v=struct.unpack_from('<Q',d,off)[0]
    return v & 0xFFFFFFFF if v else 0
class Font:
    def __init__(self, font_t):
        self.addr=font_t
        self.line_height, self.base_line = struct.unpack_from('<ii',d,font_t+24)
        dsc=ptr(font_t+40); self.fallback=ptr(font_t+48)
        self.bitmap=ptr(dsc); self.gdsc=ptr(dsc+8); cm=ptr(dsc+16); kern=ptr(dsc+24)
        self.kern_scale, bits = struct.unpack_from('<HH',d,dsc+32)
        self.cmap_num=bits & 0x1ff; self.bpp=(bits>>9)&0xf; self.kern_classes=(bits>>13)&1; self.fmt=(bits>>14)&3
        self.cmaps=[]
        for i in range(self.cmap_num):
            o=cm+32*i
            rs,rl,gs=struct.unpack_from('<IHH',d,o)
            ul=ptr(o+8); gol=ptr(o+16); ll=struct.unpack_from('<H',d,o+24)[0]; ty=struct.unpack_from('<I',d,o+28)[0]
            ulist=list(struct.unpack_from('<%dH'%ll,d,ul)) if ul and ll else []
            self.cmaps.append((rs,rl,gs,ulist,gol,ll,ty))
        self.kern=None
        if kern and self.kern_classes:
            pv=ptr(kern); lm=ptr(kern+8); rm=ptr(kern+16); lc,rc=struct.unpack_from('<BB',d,kern+24)
            self.kern=(pv,lm,rm,lc,rc)
    def gid(self,cp):
        for rs,rl,gs,ulist,gol,ll,ty in self.cmaps:
            rcp=cp-rs
            if rcp<0 or rcp>=rl: continue
            if ty==2: return gs+rcp
            if ty==0: return gs+d[gol+rcp]
            i=bisect.bisect_left(ulist,rcp)
            if i<len(ulist) and ulist[i]==rcp:
                if ty==3: return gs+i
                return gs+struct.unpack_from('<H',d,gol+2*i)[0]
            return 0
        return 0
    def glyph(self,g):
        b,a,bw,bh,ox,oy=struct.unpack_from('<IIHHhh',d,self.gdsc+16*g)
        px=[]
        for i in range(bw*bh):
            byte=d[self.bitmap+b+i//2]
            px.append((byte>>4) if i%2==0 else (byte&15))
        return dict(adv=a,w=bw,h=bh,ox=ox,oy=oy,px=px)
    def kv(self,g1,g2):
        if not self.kern: return 0
        pv,lm,rm,lc,rc=self.kern
        l=d[lm+g1]; r=d[rm+g2]
        if l>0 and r>0:
            v=struct.unpack_from('<b',d,pv+(l-1)*rc+(r-1))[0]
            return (v*self.kern_scale)>>4
        return 0
def chain(start=0x9f0710):
    fonts=[]; f=start
    while f:
        F=Font(f); fonts.append(F); f=F.fallback
    return fonts

fonts=chain()[:3]
SYMS="·•●○√×▲▼▶↑→←»›…—–°±≥─│┌┐└┘├┼━▁▄█■□◆"
chars=[chr(c) for c in range(0x20,0x7f)]+list(SYMS)+list("«‹")
glyphs={}
for ch in chars:
    cp=ord(ch)
    for k,F in enumerate(fonts):
        g=F.gid(cp)
        if g:
            G=F.glyph(g)
            px=G['px']+([0] if len(G['px'])%2 else [])
            packed=bytes((px[i]<<4)|px[i+1] for i in range(0,len(px),2))
            glyphs[ch]=[k,G['adv'],G['w'],G['h'],G['ox'],G['oy'],base64.b64encode(packed).decode()]
            break
kern=[]
for k,F in enumerate(fonts[:2]):
    pv,lm,rm,lc,rc=F.kern
    cls={}
    for ch in chars:
        g=F.gid(ord(ch))
        if g: cls[ch]=(d[lm+g],d[rm+g])
    L=sorted({v[0] for v in cls.values() if v[0]>0}); R=sorted({v[1] for v in cls.values() if v[1]>0})
    li={c:i+1 for i,c in enumerate(L)}; ri={c:i+1 for i,c in enumerate(R)}
    vals=bytes(d[pv+(l-1)*rc+(r-1)] for l in L for r in R)
    kern.append({'classes':{ch:[li.get(v[0],0),ri.get(v[1],0)] for ch,v in cls.items() if v!=(0,0)},'right':len(R),'values':base64.b64encode(vals).decode(),'scale':F.kern_scale})
missing=[c for c in chars if c not in glyphs]
print('missing',missing,file=sys.stderr)
print('lens fonts',[(F.line_height,F.base_line) for F in fonts],file=sys.stderr)
out=[]
out.append("// Generated from the font tables built into the Even Hub simulator 0.9.5 (an LVGL bitmap font,")
out.append("// 4 bits a pixel; see README.md in this folder). Do not edit by hand.")
out.append("")
out.append("/** [font, advance in 1/16 px, box width, box height, x offset, y offset, 4-bit pixels in base64] */")
out.append("export type GlyphRecord = readonly [number, number, number, number, number, number, string];")
out.append("")
out.append(f"export const LINE_HEIGHT = {fonts[0].line_height};")
out.append(f"export const BASE_LINE = {fonts[0].base_line};")
out.append("")
out.append("export const GLYPHS: Readonly<Record<string, GlyphRecord>> = {")
for ch,r in glyphs.items():
    out.append(f"  {json.dumps(ch, ensure_ascii=False)}: {json.dumps(r)},")
out.append("};")
out.append("")
out.append("/** Class kerning of the two text fonts: per character [left class, right class], the right class")
out.append(" * count, and the pair values (int8, 1/16 px) in base64. */")
out.append("export interface KernTable {")
out.append("  classes: Readonly<Record<string, readonly [number, number]>>;")
out.append("  right: number;")
out.append("  values: string;")
out.append("}")
out.append("")
out.append("export const KERNING: readonly KernTable[] = [")
for kt in kern:
    out.append("  {")
    out.append("    classes: {")
    for ch,v in kt['classes'].items(): out.append(f"      {json.dumps(ch, ensure_ascii=False)}: {json.dumps(v)},")
    out.append("    },")
    out.append(f"    right: {kt['right']},")
    out.append(f"    values: {json.dumps(kt['values'])},")
    out.append("  },")
out.append("];")
open(sys.argv[2],'w').write("\n".join(out)+"\n")
print([kt['scale'] for kt in kern], [kt['right'] for kt in kern], [len(kt['values']) for kt in kern], file=sys.stderr)
