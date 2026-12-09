import { allNodesOf } from '../../../figma-naming/tool/src/inventory.mjs';
import { viewportScale } from './pixel-scope.mjs';

const unit = number => Math.abs(number - Math.round(number)) < 1e-6;
const intersects = (a,b) => a[0] < b[0]+b[2] && b[0] < a[0]+a[2] && a[1] < b[1]+b[3] && b[1] < a[1]+a[3];
const overlap = (a,b) => {
  const x = Math.max(a[0],b[0]), y = Math.max(a[1],b[1]);
  return [x,y,Math.max(0,Math.min(a[0]+a[2],b[0]+b[2])-x),Math.max(0,Math.min(a[1]+a[3],b[1]+b[3])-y)];
};

export function arrowLayerPlan(inventory, screen, nodeId, region, viewport, disabledNodeId) {
  const nodes = allNodesOf(inventory).filter(node => node.scope === screen.scope);
  const byId = new Map(nodes.map(node => [node.id,node]));
  const root = byId.get(screen.nodeId), arrow = byId.get(nodeId);
  if (!root?.box || !arrow?.box || !arrow.ancestorIds?.includes(root.id)) throw new Error('禁用箭头缺同版屏幕祖链');
  const children = Map.groupBy(nodes.filter(node => node.designVisible !== false && node.visible !== false),node => node.parentId);
  const scale = viewportScale(screen,viewport);
  const rect = box => [(box.x-root.box.x)*scale,(box.y-root.box.y)*scale,box.w*scale,box.h*scale];
  const painted = node => node.renderBox && root.pageBox ? [(node.renderBox.x-root.pageBox.x)*scale,
    (node.renderBox.y-root.pageBox.y)*scale,node.renderBox.w*scale,node.renderBox.h*scale] : rect(node.box);
  const makeLayer = (node,clip,stage) => {
    const box = rect(node.box);
    return {nodeId:node.id,box,clip,scale:[box[0],box[1],box[2],box[3]].every(unit) ? scale : 1,stage};
  };
  const visiblePaint = p => p.visible !== false && p.opacity !== 0 && p.color?.a !== 0;
  const ancestry = new Set(arrow.ancestorIds);
  const stack = [];
  function walk(node, inheritedClip) {
    const clip = node.clipsContent ? overlap(inheritedClip,rect(node.box)) : inheritedClip;
    const style = node.style ?? {};
    if ([...(style.fills ?? []),...(style.strokes ?? []),...(style.effects ?? [])].some(visiblePaint)
      || (style.opacity ?? 1) !== 1 || !['NORMAL','PASS_THROUGH'].includes(style.blendMode ?? 'PASS_THROUGH')) {
      throw new Error('禁用箭头的祖容器存在无法拆分的绘制：'+node.id);
    }
    for (const child of children.get(node.id) ?? []) {
      if (!child.box || !intersects(painted(child),region) || !intersects(clip,region)) continue;
      if (child.id === arrow.id) stack.push(makeLayer(child,clip,'arrow'));
      else if (ancestry.has(child.id)) walk(child,clip);
      else {
        const blend = child.style?.blendMode;
        if (blend && !['PASS_THROUGH','NORMAL'].includes(blend)) throw new Error('禁用箭头的重叠图层含不支持混合方式：'+child.id);
        stack.push(makeLayer(child,clip,'sibling'));
      }
    }
  }
  walk(root,[0,0,viewport.width,viewport.height]);
  if (stack.filter(layer => layer.stage === 'arrow').length !== 1) throw new Error('禁用箭头未在同版可见绘制顺序中唯一落位');
  if (disabledNodeId) {
    // 状态素材只提供绘制内容，锚点沿用同一按钮。
    const active = stack.find(layer => layer.stage === 'arrow');
    stack.push({...active,nodeId:disabledNodeId,stage:'authored'});
  }
  return {scale,stack};
}

export function sampleLayer(image, layer, frameScale, x, y) {
  const [left,top,width,height] = layer.box;
  const onGrid = (actual,expected) => unit(expected) ? actual === Math.round(expected)
    : actual === Math.floor(expected) || actual === Math.ceil(expected);
  if (!onGrid(image.width,width/frameScale*layer.scale) || !onGrid(image.height,height/frameScale*layer.scale)) {
    throw new Error('独立绘制 PNG 尺寸与同版层框不符：'+layer.nodeId+' '+image.width+'×'+image.height);
  }
  const [cx,cy,cw,ch] = layer.clip;
  const ratio = layer.scale / frameScale;
  const tile = [left,top,image.width/ratio,image.height/ratio];
  const limit = overlap([x,y,1,1],overlap(tile,[cx,cy,cw,ch]));
  if (!limit[2] || !limit[3]) return [0,0,0,0];
  const sx = (limit[0]-left)*ratio, sy = (limit[1]-top)*ratio;
  const ex = sx+limit[2]*ratio, ey = sy+limit[3]*ratio;
  const rgba = [0,0,0,0];
  for (let j = Math.floor(sy + 1e-6); j < Math.ceil(ey - 1e-6); j++) {
    for (let i = Math.floor(sx + 1e-6); i < Math.ceil(ex - 1e-6); i++) {
      if (i >= image.width || j >= image.height) continue;
      const index = (j*image.width+i)*4;
      const weight = (Math.min(ex,i+1)-Math.max(sx,i))*(Math.min(ey,j+1)-Math.max(sy,j))/(ratio*ratio);
      const alpha = image.data[index+3]/255*weight;
      for (let channel=0;channel<3;channel++) rgba[channel] += image.data[index+channel]*alpha;
      rgba[3] += alpha;
    }
  }
  return rgba;
}

export function compositeRegion({source, layers, scale, region, rule}) {
  const [left,top,width,height] = region;
  const samples = layers.filter(layer => layer.stage !== 'authored');
  const authored = layers.find(layer => layer.stage === 'authored');
  let hasInk = false;
  for (let y=top; y<top+height; y++) for (let x=left; x<left+width; x++) {
    let bright = [0,0,0], disabled = [0,0,0], opaque = 0, quantized = false, arrowAlpha = 0;
    for (const layer of samples) {
      const [r,g,b,a] = sampleLayer(layer.image,layer,scale,x,y);
      let replacement = [r,g,b,a];
      if (layer.stage === 'arrow') {
        arrowAlpha = a;
        hasInk ||= a > 0;
        if (authored) replacement = sampleLayer(authored.image,authored,scale,x,y);
        else {
          const gray = rule.grayscale.reduce((sum,weight,index) => sum + weight * [r,g,b][index],0) * rule.brightness * rule.opacity;
          replacement = [gray,gray,gray,a*rule.opacity];
        }
      }
      const foreground = [r,g,b];
      bright = bright.map((value,channel) => foreground[channel] + value*(1-a));
      disabled = disabled.map((value,channel) => replacement[channel] + value*(1-replacement[3]));
      opaque = a + opaque*(1-a);
      // A fully opaque sample can still be quantized after reducing several native pixels.
      if (a >= 1-1e-6) quantized = layer.scale !== scale;
      else if (a > 0) quantized = true;
    }
    const index = (y*source.width+x)*4;
    if (opaque < 1-1e-6 || source.data[index+3] !== 255) throw new Error('独立背景层未覆盖禁用箭头裁框');
    for (let channel=0; channel<3; channel++) {
      const expected = Math.round(bright[channel]);
      if (Math.abs(source.data[index+channel]-expected) > (quantized ? rule.premultipliedChannelError : 0)) {
        throw new Error('独立亮态图层无法复现同版原图：('+x+','+y+') 通道 '+channel
          +' 原图 '+source.data[index+channel]+'，独立合成 '+expected);
      }
      if (arrowAlpha > 0 || authored) source.data[index+channel] = Math.round(disabled[channel]);
    }
  }
  if (!hasInk) throw new Error('独立亮态箭头没有可见绘制');
}
