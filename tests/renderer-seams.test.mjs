import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCanvas } from '@napi-rs/canvas';
import { drawMesh } from '../dist-runtime/skel-runtime.js';

test('opaque cloth mesh does not expose the background along internal triangle edges', () => {
  const texture=createCanvas(128,128),tc=texture.getContext('2d');
  tc.fillStyle='#fae4d3';tc.fillRect(0,0,128,128);
  const verts=[0,0,128,0,128,128,0,128,54.3,15.7];
  const mesh={type:'mesh',width:128,height:128,uvs:verts.map(v=>v/128),triangles:[0,1,4,1,2,4,2,3,4,3,0,4]};
  for(const [sx,sy,angle] of [[.7,.7,0],[1,1,0],[1.3,1.3,0],[1,-1,0],[.8,1.2,.25]]){
    const c=createCanvas(240,240),ctx=c.getContext('2d');ctx.translate(50,sy<0?200:20);ctx.rotate(angle);ctx.scale(sx,sy);
    drawMesh(ctx,texture,mesh,verts);
    const pixels=ctx.getImageData(0,0,240,240).data,m=ctx.getTransform().inverse();let minAlpha=255;
    for(let y=0;y<240;y++)for(let x=0;x<240;x++){
      const px=m.a*(x+.5)+m.c*(y+.5)+m.e,py=m.b*(x+.5)+m.d*(y+.5)+m.f;
      if(px>4&&px<124&&py>4&&py<124)minAlpha=Math.min(minAlpha,pixels[(y*240+x)*4+3]);
    }
    assert.ok(minAlpha>=250,`transform ${sx},${sy},${angle}: opaque interior has alpha ${minAlpha}`);
  }
});
