# Per persona: which causes put something on Ben's desk; how many personas had each; whether that was the only Ben item.
import json,glob,re,sys,collections
d=sys.argv[1]
def cause(h):
  if h.startswith('card: call_task'): return None
  m=re.search(r'"failureCode":"([a-z_]+)"',h)
  if 'communication_preference:' in h: return 'A text-preference confirmation blocked ('+(m.group(1) if m else '?')+')'
  if h.startswith('card: communication_unresolved_hold') and 'confirm_opt_out' in h: return 'B opt-out review (classifier unsure or a stop)'
  if 'handyman_notice_' in h: return 'Z harness: handyman notice template not configured'
  if 'completion_validation_failed' in h: return 'Z harness: seeded history'
  if h.startswith('card: communication_unresolved_hold') and '"itemId"' in h: return None
  if h.startswith('held:'):
    r=re.search(r'reason="([^"]*)',h); r=r.group(1) if r else '?'
    if r.startswith('confirm_opt_out'): return 'B opt-out review (classifier unsure or a stop)'
    if r.startswith('router_escalation'): return 'C router escalation: '+r.split(':',1)[1].strip()
    if r.startswith('fact_not_approved'): return 'D fact_not_approved (no KB entry)'
    if r.startswith('daily reply cap'): return 'E daily reply cap (8)'
    if r.startswith('the lead reply was refused'): return 'F lead reply refused by a guard: '+r[28:90]
    if r.startswith('send_refused'): return 'F send refused: '+r[14:80]
    if r.startswith('scope_changed'): return 'G scope change review'
    if r.startswith('emergency'): return 'H emergency pre-check'
    if r.startswith('to ben') or r.startswith('question_for_ben') or r.startswith('other'): return 'I lead flag_human/escalate: '+r[:70]
    return 'J other held: '+r[:70]
  if h.startswith('card: '): return 'K card '+h[6:40]
  return None
per=collections.defaultdict(set); ex=collections.defaultdict(list); n=0
for f in sorted(glob.glob(d+'/personas/*.json')):
  r=json.load(open(f)); n+=1
  for t in r['turns']:
    for h in t.get('heldDetail',[]):
      c=cause(h)
      if c:
        per[c].add(r['id'])
        if len(ex[c])<4: ex[c].append(f"{r['id']} t{t['n']}: {h[:200]}")
print('personas',n)
for c,s in sorted(per.items(), key=lambda kv:-len(kv[1])): print(len(s), c)
if len(sys.argv)>2:
  for c,e in ex.items(): print('##',c); [print('   ',x) for x in e]
