// Synthetic neighbourhood library. Indexes are the successive saved versions.
const intro = '每周六清晨，志愿者会把还回来的书放上窗边的木架。要是想借的书还没回来，可以在小程序里点一下预约。轮到你时，图书角会发短信通知你。'
    + '请在收到消息后的两天内到活动室取书，进门后向志愿者出示借阅码。如果临时来不了，可以在小程序里取消预约，把这本书留给排在后面的邻居。';
const article = text => '# 怎样预约一本书\n\n' + text + '\n';
const policy = (days, limit, notice, times, overdue, renew, grace, fee, sms) => [
    '# 图书角借阅公约', '',
    '## 借书',
    '每次最多借' + limit + '本。',
    '借期为' + days + '天。',
    notice + '提醒还书。', '',
    '## 续借',
    '每本可续借' + times + '次。',
    '每次顺延' + renew + '天。',
    overdue + '的书不能续借。', '',
    '## 还书',
    '到期后宽限' + grace + '天。',
    fee + '收取逾期费。',
    '还书后发送' + sms + '。'
].join('\n');
const rounds = [
    policy('七','两','到期当天','一','有人预约','三','一','按天','短信'),
    policy('十四','三','到期当天','一','已经逾期','七','一','按天','短信'),
    policy('十四','三','提前一天','一','已经逾期','七','一','不再','站内消息'),
    policy('十四','五','提前一天','两','已经逾期','七','三','不再','站内消息')
];
const files = {
    '借阅指南.md': ['# 借书\n\n凭身份证到前台领取图书。\n', '# 借书\n\n凭借阅码到前台领取图书。\n'],
    '续借规则.ts': ['// 续借次数上限\nconst 续借上限 = 1;\n', '// 续借次数上限\nconst 续借上限 = 2;\n'],
    '预约提醒.ts': [null, 'export function 到书提醒(书名: string) {\n  return `《${书名}》已到，请及时取书。`;\n}'],
    '借书证.ts': ['const 有效期 = 180;', 'const 有效期 = 365;'],
    '还书须知.md': ['到前台登记归还。', '在自助机扫码归还。'],
    '值班表.csv': ['星期,时段\n周六,上午', '星期,时段\n周六,上午\n周日,下午'],
    '馆藏查询.ts': ['const 每页条数 = 10;', 'const 每页条数 = 20;']
};
const rules = '借阅公约.md', guide = '预约说明.md', notes = '取书须知.md';
const base = {
    [rules]: rounds[0], [guide]: article(intro),
    [notes]: '# 预约取书\n\n到书后保留两天。\n请在前台出示借阅码。\n',
    ...Object.fromEntries(Object.entries(files).map(([k,v])=>[k,v[0]]).filter(([,v])=>v))
};
module.exports = {base, files, rules, rounds, guide, notes,
    revision: article(intro.replace('清晨','午后').replace('短信','邮件'))};
