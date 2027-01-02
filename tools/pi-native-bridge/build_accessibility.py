#!/usr/bin/env python3
import os, glob, re, json
HOME=os.path.expanduser('~')
logp=os.path.join(HOME,'.config/pi/pi-native-bridge/bridge.log')
log=open(logp).read() if os.path.exists(logp) else ''
tools_by_src={}; cmds_by_src={}
for m in re.finditer(r'^\S+ tool (\S+) from (\S+)$', log, re.M): tools_by_src.setdefault(m.group(2), []).append(m.group(1))
for m in re.finditer(r'^\S+ command (\S+) from (\S+)$', log, re.M): cmds_by_src.setdefault(m.group(2), []).append(m.group(1))
providers=[]
for m in re.finditer(r'^\S+ provider (\S+) from (\S+)$', log, re.M): providers.append(m.group(1)) if False else None
sources=[]
for root in [os.path.join(HOME,'.pi/agent/extensions'), os.path.join(HOME,'.pi/agent/packages')]:
 for d in sorted(glob.glob(root+'/*')):
  if os.path.isdir(d): sources.append((os.path.basename(d), 'pi', d))
npm=os.path.join(HOME,'.pi/agent/npm/node_modules')
for p in ['pi-web-access','pi-chrome','@ogulcancelik/pi-herdr','pi-ollama-cloud','pi-antigravity','pi-apple-fm','pi-commandcode-provider']:
 d=os.path.join(npm,p)
 if os.path.isdir(d): sources.append((p,'npm',d))
# dedupe
seen=set(); uniq=[]
for n,k,d in sources:
 if (n,k) in seen: continue
 seen.add((n,k)); uniq.append((n,k,d))
sources=uniq
equiv={
 'cf-affinity':['models.json x-session-affinity header','pi_provider_list'],
 'colab-lifecycle':['models.json google-colab/strata-colab providers','terminal_* / bash'],
 'compact-footer':['Pi Roam transcript/footer UI (built-in)'],
 'dsh-context':['Pi Roam context plugin','~/.config/pi/AGENTS.md'],
 'fetch-retry':['Pi Roam provider retry (built-in)'],
 'fs-guard':['Pi Roam role-based file tools'],
 'gateway-cost':['cmd_rate','Pi Roam model cost metadata'],
 'hide-redacted-thinking':['Pi Roam transcript settings (built-in)'],
 'image-budget':['Pi Roam image handling (pi-images built-in)'],
 'omlx-lifecycle':['models.json omlx provider','terminal_* / bash'],
 'ptc':['Pi Roam codemode (pi.harness.codemode)'],
 'strata-lifecycle':['models.json strata providers','terminal_* / bash'],
 'executor-skills':['executor MCP','~/.agents/skills'],
 'pi-plamo-translate':['plamo_translate','plamo_status','skill plamo-translate'],
 'pi-web-access':['web_search','source_check','fetch_content','get_search_content','web_enable','google_search','read_url_content','generate_image'],
 'pi-chrome':['cmd_chrome','executor MCP browser tools'],
 '@ogulcancelik/pi-herdr':['Pi Roam terminals/UI (built-in equivalent)','terminal_* tools'],
 'pi-antigravity':['cmd_antigravity_* commands'],
 'pi-apple-fm':['cmd_apple_fm'],
 'pi-commandcode-provider':['cmd_commandcode_refresh','cmd_commandcode_status'],
 'pi-claude-agent-sdk-provider':['pi_provider_list','models.json / auth.json providers'],
 'pi-claudex-provider':['pi_provider_list','models.json / auth.json providers'],
 'pi-my-clinepass-provider':['pi_provider_list','models.json / auth.json providers'],
 'pi-my-cursor-provider':['pi_provider_list','models.json / auth.json providers'],
 'pi-my-devin-cli-provider':['pi_provider_list','models.json / auth.json providers'],
 'pi-my-gemini-api':['pi_provider_list','models.json / auth.json providers'],
}
manifest={'generated_at':__import__('datetime').datetime.now(__import__('datetime').timezone.utc).isoformat(),'sources':[]}
missing=[]
for name,kind,dirp in sources:
 tools=[]; cmds=[]
 for src,ts in tools_by_src.items():
  if name in src: tools+=ts
 for src,cs in cmds_by_src.items():
  if name in src: cmds+=cs
 tools=sorted(set(tools)); cmds=sorted(set(cmds))
 access=[]
 if tools: access += [f'mcp__pi_extensions__{t}' for t in tools]
 if cmds: access += [f'mcp__pi_extensions__cmd_{c.replace("-","_")}' for c in cmds]
 if not access and name in equiv: access = equiv[name]
 if not access: missing.append(name)
 manifest['sources'].append({'name':name,'kind':kind,'path':os.path.realpath(dirp),'tools':tools,'commands':cmds,'access':access,'accessible':bool(access)})
manifest['all_accessible']=not missing and all(s['accessible'] for s in manifest['sources'])
manifest['missing']=missing
out=os.path.join(HOME,'.config/pi/pi-native-bridge/accessibility.json')
open(out,'w').write(json.dumps(manifest,indent=1,ensure_ascii=False))
print('sources',len(sources),'missing',missing,'all_accessible',manifest['all_accessible'])
