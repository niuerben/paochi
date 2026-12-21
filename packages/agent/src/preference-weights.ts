import {
  normalizeWeightKey, preferenceAliases, type Job, type PreferenceWeight, type WeightAdjustment,
} from '@paochi/contracts';

type Target = PreferenceWeight['targetType'];
const names = (Object.keys(preferenceAliases) as Target[]).flatMap(targetType =>
  Object.entries(preferenceAliases[targetType]).flatMap(([targetKey, aliases]) =>
    [targetKey, ...aliases].map(name => ({ targetType, targetKey, name: name.toLowerCase() }))))
  .sort((a, b) => b.name.length - a.name.length);

export function parsePreferenceWeightSignals(text: string): WeightAdjustment[] {
  if (/[?？]\s*$/.test(text)) return [];
  const found = new Map<string, WeightAdjustment>();
  for (const clause of text.split(/[，,。；;！!\n]|但是|不过|(?=别推|远离|绝不去|不想去|不喜欢|优先看)/)) {
    if (/[?？]|什么时候|是否|能否|怎么样|吗|怎么(?!又)|为什么|如何|不排斥|不是不/.test(clause)) continue;
    const delta = /不喜欢|不想去|远离|别推|绝不去|不考虑|不要推|拒绝|不想做/.test(clause) ? -80
      : /怎么又|又给我推/.test(clause) ? -50
      : /压力太大|太远|太累|加班太多/.test(clause) ? -35
      : /想去|想干|想做|喜欢|优先看|优先考虑|只看|都可以|也行|看看|想投/.test(clause) ? 60 : 0;
    if (!delta) continue;
    let rest = clause.toLowerCase().replace(/\s/g, '');
    for (const { name, targetKey, targetType } of names) {
      if (!rest.includes(name)) continue;
      rest = rest.replaceAll(name, ' ');
      found.set(targetType + ':' + targetKey, { targetType, targetKey, delta, hardBlock: delta === -80, reason: clause.trim() });
    }
  }
  return [...found.values()];
}

export function isBlocked(weight: PreferenceWeight) {
  return weight.hardBlock || weight.score <= -80;
}

export function companyWeight(weights: PreferenceWeight[], name: string) {
  const key = normalizeWeightKey('company', name);
  return weights.find(w => w.targetType === 'company' && w.targetKey === key);
}

export function jobWeights(weights: PreferenceWeight[], job: Job) {
  return weights.filter(({ targetKey, targetType }) => {
    if (targetType === 'company') return normalizeWeightKey('company', job.company) === targetKey;
    if (targetType === 'city') {
      const locations = job.locations.join(' ') || (job.location?.status === 'known' ? String(job.location.value) : '');
      return locations.includes(targetKey);
    }
    const text = (targetType === 'trait'
      ? [job.title, job.text, job.requirements, job.responsibilities].join(' ').replace(/(?:非|不是|无)外包/g, '')
      : job.title.replace(/招聘(?=信息|公告)/g, '')).toLowerCase().replace(/\s/g, '');
    return [targetKey, ...(preferenceAliases[targetType][targetKey] ?? [])]
      .some(name => text.includes(name.toLowerCase()));
  });
}
