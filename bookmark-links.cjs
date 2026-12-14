const dns=require('node:dns/promises'),net=require('node:net');
function expandIPv6(raw){
  const ip=raw.replace(/^\[|\]$/g,'').split('%')[0];
  let work=ip;
  const v4=work.match(/:(\d+\.\d+\.\d+\.\d+)$/);
  if(v4){
    if(net.isIP(v4[1])!==4)return null;
    const p=v4[1].split('.').map(Number);
    work=work.slice(0,-v4[1].length)+((p[0]<<8)|p[1]).toString(16)+':'+((p[2]<<8)|p[3]).toString(16);
  }
  const halves=work.split('::');
  if(halves.length>2)return null;
  const left=halves[0]?halves[0].split(':'):[];
  const right=halves.length===2&&halves[1]?halves[1].split(':'):[];
  const missing=8-left.length-right.length;
  if(halves.length===1?missing!==0:missing<0)return null;
  const groups=[...left,...Array(missing).fill('0'),...right].map(g=>parseInt(g,16));
  return groups.length===8&&groups.every(n=>Number.isInteger(n)&&n>=0&&n<=0xffff)?groups:null;
}
function publicIPv4(a,b){
  return !(a===0||a===10||a===127||a>=224||(a===169&&b===254)||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||(a===100&&b>=64&&b<=127));
}
function publicAddress(raw){
  const ip=String(raw||'').replace(/^\[|\]$/g,'').split('%')[0];
  if(net.isIP(ip)===4){const [a,b]=ip.split('.').map(Number);return publicIPv4(a,b);}
  if(net.isIP(ip)!==6)return false;
  const g=expandIPv6(ip);
  if(!g)return false;
  // Unspecified ::, loopback ::1
  if(g.slice(0,7).every(x=>x===0)&&(g[7]===0||g[7]===1))return false;
  // IPv4-mapped ::ffff:0:0/96 or IPv4-translated / NAT64 64:ff9b::/96
  if((g.slice(0,5).every(x=>x===0)&&(g[5]===0xffff||g[5]===0))||(g[0]===0x0064&&g[1]===0xff9b&&g.slice(2,6).every(x=>x===0)))
    return publicIPv4(g[6]>>8,g[6]&0xff);
  // ULA fc00::/7, link-local fe80::/10, multicast ff00::/8
  if((g[0]&0xfe00)===0xfc00||(g[0]&0xffc0)===0xfe80||(g[0]&0xff00)===0xff00)return false;
  return true;
}
async function checkLinks(items,fetch){
  if(!Array.isArray(items)||items.length>2000)throw Error('每批最多检查 2000 个网络链接');
  const results=[],cache=new Map();let next=0;
  async function one(uri){try{
    let url=new URL(uri);for(let redirects=0;redirects<6;redirects++){
      if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error('仅检测公开 HTTP(S) 链接');
      const host=url.hostname.replace(/^\[|\]$/g,'');
      const addresses=net.isIP(host)?[{address:host}]:await dns.lookup(host,{all:true});
      if(!addresses.length||addresses.some(x=>!publicAddress(x.address)))throw Error('本地或私有网络地址未检测');
      const r=await fetch(url.href,{method:'HEAD',redirect:'manual',credentials:'omit',signal:AbortSignal.timeout(8000)});
      await r.body?.cancel();if([301,302,303,307,308].includes(r.status)){const loc=r.headers.get('location');if(!loc)throw Error('重定向缺少目标地址');url=new URL(loc,url);continue;}
      return {status:[404,410].includes(r.status)?'dead':r.status>=200&&r.status<300?'ok':'unknown',message:`HTTP ${r.status}`};
    }throw Error('重定向过多');
  }catch(e){return {status:'unknown',message:e.message};}}
  await Promise.all(Array.from({length:4},async()=>{while(next<items.length){const item=items[next++];if(!item||typeof item.uri!=='string'||item.uri.length>8192)throw Error('链接无效');if(!cache.has(item.uri))cache.set(item.uri,one(item.uri));results.push({id:item.id,...await cache.get(item.uri)});}}));return results;
}
module.exports={checkLinks,publicAddress};
