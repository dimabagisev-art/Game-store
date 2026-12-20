// Original, scalable portraits for both the roster and the board. All paths are local constants.
const palette = {
  pip:['#b4ebd8','#356679','#ffd979','#55b9b0'],
  fox:['#ffdbb0','#ed6632','#fff3de','#0b6666'],
  atlas:['#ffe194','#895544','#efb788','#3678ac'],
  lynx:['#b3caff','#576e91','#dae6f7','#233659'],
  takt:['#9cf1de','#303570','#a5a0f5','#4184ad'],
  mira:['#ffdaea','#91588b','#fff2d9','#dd6b8c'],
  riff:['#b0dcff','#688a97','#f7f2d9','#f7974c'],
};
export function portrait(id) {
  const [bg,fur,light,scarf] = palette[id] || palette.pip;
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns,'svg');
  svg.setAttribute('viewBox','0 0 100 100');
  svg.setAttribute('class','arc-face');
  svg.setAttribute('aria-hidden','true');
  const dark = '#1c2139', gold = '#ffcd54';
  function path(d, fill, stroke, width = 2) {
    const p = document.createElementNS(ns,'path');
    p.setAttribute('d',d);
    p.setAttribute('fill',fill || 'none');
    if (stroke) {
      p.setAttribute('stroke',stroke);
      p.setAttribute('stroke-width',width);
      p.setAttribute('stroke-linecap','round');
    }
    svg.append(p);
  }
  const dot = (x,y,r,fill) => path(`M${x-r} ${y}a${r} ${r} 0 1 0 ${2*r} 0a${r} ${r} 0 1 0 ${-2*r} 0`,fill);
  const bird = id === 'mira' || id === 'pip';
  path('M0 0H100V100H0Z',bg);
  dot(52,79,55,'#ffffff48');
  path('M17 100Q20 69 50 68Q80 69 83 100',fur);
  path('M32 100Q38 78 50 78Q62 78 68 100',light);
  if (['atlas','riff'].includes(id)) for(const x of [26,74]){
    dot(x,29,14,fur);
    dot(x,29,8,dark);
  }
  if (['takt','lynx','fox'].includes(id)) {
    path('M17 51Q10 32 15 10Q28 14 42 28H58Q72 14 85 10Q90 32 83 51',fur);
    path('M20 40L19 19L35 31M80 40L81 19L65 31',id === 'fox' ? dark : '#ed91ad');
    if(id === 'lynx') path('M16 20L10 3L23 16M84 20L90 3L77 16',dark);
  }
  if(id === 'pip') path('M33 28L24 11L43 19L53 7L58 25',fur);
  if(id === 'mira') path('M21 44L12 13L46 28H54L88 13L79 44',fur);
  path('M21 77Q50 88 79 77L76 89Q52 99 24 89Z',scarf);
  path('M15 54Q15 21 50 21Q85 21 85 54Q85 81 50 82Q15 81 15 54',fur);
  if (bird) {
    dot(34,51,18,light);dot(66,51,18,light);
    path('M19 53Q50 65 81 53Q81 80 50 82Q19 80 19 53',light);
  } else if(id==='fox' || id==='lynx' || id==='riff') {
    path('M15 42L6 55L14 56L10 63L27 72L25 78Q50 90 75 78L73 72L90 63L86 56L94 55L85 42',fur);
    path('M10 58Q36 46 50 67Q64 46 90 58Q78 82 50 83Q22 82 10 58',light);
    if(id==='riff') path('M13 47Q35 32 50 49Q65 32 87 47Q71 77 50 57Q29 77 13 47',dark);
  } else {
    dot(43,66,11,light); dot(57,66,11,light);
    if(id==='takt') path('M50 23L53 30L60 33L53 36L50 43L47 36L40 33L47 30Z',gold);
  }
  if(id==='lynx') path('M38 24L43 36L45 23H55L57 36L62 24M49 21L50 38L53 21',dark);
  for(const x of [33,67]) {
    dot(x,51, id==='mira'?14:9, id==='takt'?'#79ebdc':id==='lynx'?gold:'#fffdf5');
    dot(x,51,id==='mira'?9:6.7,dark);dot(x-2,48,2.5,'#fff');
  }
  if(id==='mira') path('M17 49a16 16 0 1 0 32 0a16 16 0 1 0 -32 0M51 49a16 16 0 1 0 32 0a16 16 0 1 0 -32 0',null,dark,2.6);
  if (bird) path('M41 60L50 55L59 60L50 71Z','#ed9138');
  else {
    path('M43 61Q50 57 57 61Q57 64 50 67Q43 64 43 61',dark);
    path('M50 66Q46 73 40 68M50 66Q54 73 60 68',null,dark);
  }
  if(id==='takt'){
    path('M9 61L27 63M11 72L27 68M91 61L73 63M89 72L73 68',null,'#fffbe2');
    path('M50 80L59 88L50 97L41 88Z',gold);
  }
  if(id==='lynx'||id==='fox') path('M23 39L42 44M77 39L58 44',null,dark,3);
  return svg;
}
