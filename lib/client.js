/**
 * WorkBuddy 网关管理 —— 客户端卡片
 *
 * 必须是 window.__ModuleLoader__.load 格式：普通 ESM 的 export 会被静默忽略。
 *
 * 交互设计取舍：
 *  · 列表页一眼看全：状态灯、今日/本小时用量、剩余额度、下次恢复时间
 *  · 编辑走「内联展开」，不弹模态框——DSH 卡片区域窄，弹层容易超出可视区
 *  · 所有限额留空 = 不限，符合直觉；数值输入用 text 而非 number，
 *    因为用户可能想清空（number 输入清空会变 NaN 很难处理）
 */

window.__ModuleLoader__.load({
  id: 'dsh-workbuddy-gateway-ui',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    let react = require('react');
    const h = react.createElement;

    const BASE = '/plugins/dsh-workbuddy-gateway-ui';
    const URL_LIST = BASE + '/keys';
    const URL_SAVE = BASE + '/keys/save';
    const URL_DELETE = BASE + '/keys/delete';
    const URL_STATUS = BASE + '/status';

    const CARD_KEYS = [
      'dsh-workbuddy-gateway-ui',
      'include:dsh-workbuddy-gateway-ui',
      'workbuddy-gateway-ui',
    ];

    const S = {
      label: { width: 108, fontSize: 12, opacity: 0.75, flex: '0 0 auto' },
      input: {
        width: '100%',
        padding: '4px 6px',
        fontSize: 12,
        background: 'rgba(128,128,128,.12)',
        border: '1px solid rgba(128,128,128,.25)',
        borderRadius: 4,
        color: 'inherit',
        boxSizing: 'border-box',
      },
      row: { display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0' },
      card: {
        border: '1px solid rgba(128,128,128,.22)',
        borderRadius: 6,
        padding: 10,
        marginBottom: 8,
      },
      btn: {
        padding: '3px 10px',
        fontSize: 12,
        borderRadius: 4,
        border: '1px solid rgba(128,128,128,.3)',
        background: 'rgba(128,128,128,.12)',
        color: 'inherit',
        cursor: 'pointer',
      },
      btnPrimary: {
        padding: '3px 12px',
        fontSize: 12,
        borderRadius: 4,
        border: '1px solid #4f8ef7',
        background: '#4f8ef7',
        color: '#fff',
        cursor: 'pointer',
      },
      btnAccent: {
        padding: '3px 10px',
        fontSize: 12,
        borderRadius: 4,
        border: '1px solid rgba(79,142,247,.5)',
        background: 'rgba(79,142,247,.14)',
        color: '#4f8ef7',
        cursor: 'pointer',
      },
      btnDanger: {
        padding: '3px 10px',
        fontSize: 12,
        borderRadius: 4,
        border: '1px solid rgba(229,72,77,.5)',
        background: 'rgba(229,72,77,.14)',
        color: '#e5484d',
        cursor: 'pointer',
      },
      mono: { fontFamily: 'ui-monospace, monospace', fontSize: 11 },
      small: { fontSize: 11, opacity: 0.6 },
    };

    /**
     * 当前主题是不是深色。
     *
     * 为什么需要：原生 <select> 的**下拉列表**由操作系统渲染，不吃 CSS 的
     * background——深色主题下它会用白底，而文字颜色继承了页面的近白色，
     * 结果就是白底白字完全看不清。唯一可靠的两个开关是：
     *   ① color-scheme 让浏览器用深色渲染原生控件（含下拉列表）
     *   ② option 上显式写 background-color 兜底（部分内核忽略 ①）
     * 但 ② 写死深色会在浅色主题下很突兀，所以先判断主题再选色。
     */
    function isDarkTheme() {
      try {
        const bg = getComputedStyle(document.body).backgroundColor;
        const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(bg || '');
        if (!m) return true; // 拿不到就按 DSH 默认深色处理
        const lum = 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]);
        return lum < 128;
      } catch (e) {
        return true;
      }
    }

    /** 原生控件（select / time / datetime-local）在深色下的配色。 */
    function nativeControlColors() {
      return isDarkTheme()
        ? { scheme: 'dark', bg: '#252525', fg: '#e8e8e8' }
        : { scheme: 'light', bg: '#ffffff', fg: '#1a1a1a' };
    }
    function humanize(ms, nowMs) {
      if (!ms) return null;
      const diff = ms - (nowMs || Date.now());
      if (diff <= 0) return { text: '已恢复', at: ms };
      const min = Math.ceil(diff / 60000);
      let span;
      if (min < 60) span = min + ' 分钟后';
      else if (min < 1440) span = Math.floor(min / 60) + ' 小时 ' + (min % 60) + ' 分钟后';
      else span = Math.floor(min / 1440) + ' 天后';
      const when = new Date(ms).toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      });
      return { text: span + '（' + when + '）', at: ms };
    }

    function fmtNum(v) {
      if (v === null || v === undefined) return '不限';
      return String(v);
    }

    /**
     * 为某个 Key 生成一段「粘贴即用」的配置提示词。
     *
     * 设计要点：
     *  · 只列出这个 Key 实际能用的模型（白名单外的写进去只会让它调不通）
     *  · 带上真实上下文/输出上限，并明确写「手填数字，不要用下拉快捷档」，
     *    否则 AI 会照着客户端的 32K/64K 预设填
     *  · 把该 Key 的限额和时段也写进去，方便用户知道自己的可用范围
     *  · 是纯文本，粘给任何 AI 工具都能照做
     */
    function buildPrompt(k, models, gw) {
      const port = (gw && gw.port) || 8787;

      /**
       * 选哪个地址写进提示词。
       *
       * 坚决不用 window.location.hostname：DSH 页面可能跑在打包环境里，
       * 那里 hostname 会是 "app" 这种假主机名，拼出来的
       * http://app:8787/v1 客户端根本连不上（用户实测踩过）。
       *
       * 优先用 Host 侧给的局域网 IP（真实网卡地址）；
       * 一个都没有才退回 127.0.0.1（只能本机用，但至少是有效地址）。
       */
      const lanIps = (gw && Array.isArray(gw.lanIps) && gw.lanIps.length > 0) ? gw.lanIps : [];
      const lanHost = lanIps.length > 0 ? lanIps[0].ip : null;
      const baseUrl = 'http://' + (lanHost || '127.0.0.1') + ':' + port + '/v1';
      const allUrls = lanIps.map(function (x) { return 'http://' + x.ip + ':' + port + '/v1'; });
      if (allUrls.indexOf('http://127.0.0.1:' + port + '/v1') === -1) {
        allUrls.push('http://127.0.0.1:' + port + '/v1');
      }

      // 白名单为 null = 全部可用；为数组 = 只有列出的
      let usable = models;
      if (Array.isArray(k.allowedModels)) {
        const set = k.allowedModels;
        usable = models.filter(function (m) { return set.indexOf(m.id) !== -1; });
      }

      const lines = [];
      lines.push('请帮我新增一个 OpenAI 兼容的自定义模型服务商，并按下面的配置填好。');
      lines.push('');
      lines.push('【连接信息】');
      lines.push('- 服务商类型：OpenAI 兼容 / 自定义（Custom OpenAI Compatible）');
      lines.push('- Base URL / API 地址：' + baseUrl);
      if (allUrls.length > 1) {
        lines.push('  （如果上面这个连不上，依次试：' + allUrls.filter(function (u) { return u !== baseUrl; }).join(' 、 ') + '）');
      }
      lines.push('- API Key：' + k.key);
      lines.push('- 鉴权方式：Bearer Token（Authorization: Bearer <key>）');
      lines.push('- 协议：标准 OpenAI Chat Completions（/v1/chat/completions）');
      lines.push('');

      if (k.allowedHours && k.allowedHours.length > 0) {
        const w = k.allowedHours.map(function (x) { return x.start + '-' + x.end; }).join('、');
        lines.push('【使用时段】');
        lines.push('- 本 Key 只在 ' + w + ' 可用，其他时间调用会返回 403（outside allowed hours）');
        lines.push('');
      }

      const limits = [];
      if (k.requestsPerHour != null) limits.push('每小时最多 ' + k.requestsPerHour + ' 次请求');
      if (k.requestsPerDay != null) limits.push('每天最多 ' + k.requestsPerDay + ' 次请求');
      if (k.requestsTotal != null) limits.push('总共最多 ' + k.requestsTotal + ' 次请求');
      if (k.creditPerHour != null) limits.push('每小时最多消耗 ' + k.creditPerHour + ' 积分');
      if (k.creditPerDay != null) limits.push('每天最多消耗 ' + k.creditPerDay + ' 积分');
      if (k.creditTotal != null) limits.push('总共最多消耗 ' + k.creditTotal + ' 积分');
      if (k.tokensPerHour != null) limits.push('每小时最多 ' + k.tokensPerHour + ' token');
      if (k.tokensPerDay != null) limits.push('每天最多 ' + k.tokensPerDay + ' token');
      if (k.tokensTotal != null) limits.push('总共最多 ' + k.tokensTotal + ' token');
      if (limits.length > 0) {
        lines.push('【额度限制】');
        lines.push('- ' + limits.join('；'));
        lines.push('- 超限会返回 429，并在响应头 Retry-After 里给出恢复所需秒数');
        lines.push('');
      }

      lines.push('【请把下面 ' + usable.length + ' 个模型全部添加进去，一个都不要漏】');
      lines.push('');
      lines.push('格式：模型ID | 显示名称 | 上下文窗口 | 最大输出 | 图片输入 | 思考强度档位');
      lines.push('');
      usable.forEach(function (m) {
        const ctx = m.contextWindow == null ? '默认' : String(m.contextWindow);
        const out = m.maxTokens == null ? '默认' : String(m.maxTokens);
        const img = m.supportsImages ? '支持' : '不支持';
        const eff = m.reasoningEfforts && m.reasoningEfforts.length ? m.reasoningEfforts.join(',') : '无';
        lines.push(m.id + ' | ' + (m.name || m.id) + ' | ' + ctx + ' | ' + out + ' | ' + img + ' | ' + eff);
      });
      lines.push('');

      lines.push('【高级配置要求】');
      lines.push('1. 工具调用（Function Calling / Tools）：开启。本接口支持标准 tools / tool_calls。');
      const anyImg = usable.some(function (m) { return m.supportsImages; });
      lines.push('2. 图片输入（Vision）：' + (anyImg ? '开启。' : '本 Key 无支持图片的模型，不用开。'));
      const anyEff = usable.some(function (m) { return m.reasoningEfforts && m.reasoningEfforts.length; });
      if (anyEff) {
        lines.push('3. 思考模式：开启，按上表「思考强度档位」勾选；默认强度用 high。');
        lines.push('   只勾上表列出的档位——未列出的档位会导致请求报错。');
        lines.push('   不要开启「仅思考模式」，不要开启「极致 / extreme」。');
      } else {
        lines.push('3. 思考模式：这几款模型都不支持推理档位，不要开启。');
      }
      lines.push('4. 上下文长度：按上表「上下文窗口」手填数字，不要用客户端下拉框的预设档位（32K/64K 那些只是快捷值）。');
      lines.push('5. 最大输出：同上，手填数字。');
      lines.push('6. 流式输出（stream）：开启，本接口支持标准 SSE，末端有 data: [DONE]。');
      lines.push('7. 响应里可能带 reasoning_content 字段（思考过程），客户端支持就展示。');
      if (k.defaultModel) {
        lines.push('8. 默认模型选 ' + k.defaultModel + '。');
      }
      lines.push('');
      lines.push('【填完之后请自检并告诉我】');
      lines.push('1. /v1/models 能拉到几个模型（应该是 ' + usable.length + ' 个）');
      lines.push('2. 发一条 "回复OK"，看是否正常返回');
      lines.push('3. 有失败项请把报错原文贴给我');

      return lines.join('\n');
    }

    /**
     * 复制到剪贴板。
     *
     * 优先用 navigator.clipboard（需要 https 或 localhost），
     * 退回 textarea + execCommand 兜底——DSH 有时跑在 http://127.0.0.1，
     * 那也算安全上下文，但个别浏览器/嵌入场景会拒，所以要能退。
     */
    function copyText(text) {
      return new Promise(function (resolve) {
        const fallback = function () {
          try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.left = '-9999px';
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand('copy');
            document.body.removeChild(ta);
            resolve(!!ok);
          } catch (e) {
            resolve(false);
          }
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(function () { resolve(true); }, fallback);
        } else {
          fallback();
        }
      });
    }

    /** 空表单：新建 Key 时的初始值。 */
    function emptyForm(defaultModel) {
      return {
        key: '',
        name: '',
        enabled: true,
        expiresAt: '',
        hourStart: '09:00',
        hourEnd: '18:00',
        useHours: false,
        creditPerHour: '',
        creditPerDay: '',
        creditTotal: '',
        requestsPerHour: '',
        requestsPerDay: '',
        requestsTotal: '',
        tokensPerHour: '',
        tokensPerDay: '',
        tokensTotal: '',
        allowedModels: null,
        defaultModel: defaultModel || '',
      };
    }

    /** 把后端 Key 对象转成表单值。 */
    function formOf(k) {
      const hrs = k.allowedHours && k.allowedHours.length > 0 ? k.allowedHours[0] : null;
      const fmtExp = (v) => {
        if (!v) return '';
        const ms = typeof v === 'number' ? v : Date.parse(v);
        if (!Number.isFinite(ms)) return '';
        const d = new Date(ms);
        const pad = (n) => String(n).padStart(2, '0');
        return (
          d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
          'T' + pad(d.getHours()) + ':' + pad(d.getMinutes())
        );
      };
      return {
        key: k.key,
        name: k.name || '',
        enabled: k.enabled !== false,
        expiresAt: fmtExp(k.expiresAt),
        hourStart: hrs ? hrs.start : '09:00',
        hourEnd: hrs ? hrs.end : '18:00',
        useHours: !!hrs,
        creditPerHour: k.creditPerHour == null ? '' : String(k.creditPerHour),
        creditPerDay: k.creditPerDay == null ? '' : String(k.creditPerDay),
        creditTotal: k.creditTotal == null ? '' : String(k.creditTotal),
        requestsPerHour: k.requestsPerHour == null ? '' : String(k.requestsPerHour),
        requestsPerDay: k.requestsPerDay == null ? '' : String(k.requestsPerDay),
        requestsTotal: k.requestsTotal == null ? '' : String(k.requestsTotal),
        tokensPerHour: k.tokensPerHour == null ? '' : String(k.tokensPerHour),
        tokensPerDay: k.tokensPerDay == null ? '' : String(k.tokensPerDay),
        tokensTotal: k.tokensTotal == null ? '' : String(k.tokensTotal),
        allowedModels: k.allowedModels || null,
        defaultModel: k.defaultModel || '',
      };
    }

    /** 表单 → 提交体。空字符串要变成 null，别把 "" 存进去当限额。 */
    function payloadOf(f, isNew) {
      const n = (v) => (v === '' || v === null || v === undefined ? null : Number(v));
      return {
        key: isNew ? undefined : f.key,
        name: f.name,
        enabled: f.enabled,
        expiresAt: f.expiresAt ? new Date(f.expiresAt).getTime() : null,
        allowedHours: f.useHours ? [{ start: f.hourStart, end: f.hourEnd }] : null,
        creditPerHour: n(f.creditPerHour),
        creditPerDay: n(f.creditPerDay),
        creditTotal: n(f.creditTotal),
        requestsPerHour: n(f.requestsPerHour),
        requestsPerDay: n(f.requestsPerDay),
        requestsTotal: n(f.requestsTotal),
        tokensPerHour: n(f.tokensPerHour),
        tokensPerDay: n(f.tokensPerDay),
        tokensTotal: n(f.tokensTotal),
        allowedModels: f.allowedModels && f.allowedModels.length > 0 ? f.allowedModels : null,
        defaultModel: f.defaultModel || null,
      };
    }

    function Card(props) {
      const view = props && props.view;
      const [snap, setSnap] = react.useState(null);
      const [alive, setAlive] = react.useState(null);
      const [err, setErr] = react.useState('');
      const [busy, setBusy] = react.useState(false);
      const [editing, setEditing] = react.useState(null); // { key, form, isNew }
      const [copied, setCopied] = react.useState(''); // 刚复制成功的 key，用来显示「✓ 已复制」
      const [tick, setTick] = react.useState(0); // 让「X 分钟后」自动刷新

      const load = react.useCallback(function () {
        return fetch(URL_LIST, { headers: { accept: 'application/json' } })
          .then((r) => r.json())
          .then((j) => {
            setSnap(j);
            setErr('');
            return fetch(URL_STATUS, { headers: { accept: 'application/json' } })
              .then((r) => r.json())
              .then(setAlive)
              .catch(() => setAlive(null));
          })
          .catch((e) => setErr(String((e && e.message) || e)));
      }, []);

      react.useEffect(
        function () {
          load();
          const t = setInterval(load, 15000);
          const t2 = setInterval(() => setTick((x) => x + 1), 30000);
          return function () {
            clearInterval(t);
            clearInterval(t2);
          };
        },
        [load]
      );

      function save(form, isNew) {
        setBusy(true);
        setErr('');
        fetch(URL_SAVE, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payloadOf(form, isNew)),
        })
          .then((r) => r.json().then((j) => ({ ok: r.ok, j })))
          .then(({ ok, j }) => {
            if (!ok) throw new Error(j.error || 'save failed');
            setEditing(null);
            return load();
          })
          .catch((e) => setErr(String((e && e.message) || e)))
          .then(() => setBusy(false));
      }

      function remove(key) {
        setBusy(true);
        fetch(URL_DELETE, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ key }),
        })
          .then((r) => r.json())
          .then(() => load())
          .catch((e) => setErr(String((e && e.message) || e)))
          .then(() => setBusy(false));
      }

      /**
       * 行内一键停用/启用。
       *
       * 为什么要单独一个函数而不复用 save()：save 走表单，而表单里的
       * expiresAt 是 datetime-local 字符串（精度只到分钟）。用它往返一次，
       * 1796054399000 会变成 ...340000，白丢 59 秒——用户只是想点个开关，
       * 不该把别的字段悄悄改掉。所以这里**直传后端返回的原始毫秒值**，
       * 只翻 enabled 这一个字段。
       *
       * used 不传：save handler 对已存在的 key 会从原记录里保留用量
       * （index.js `const used = existing ? existing.used ?? null : null`），
       * 传了反而会被当成字段重建。
       */
      function toggleEnable(k) {
        setBusy(true);
        setErr('');
        const body = {
          key: k.key,
          name: k.name || '',
          enabled: k.enabled === false, // 翻过来：当前停用 -> 启用
          expiresAt: k.expiresAt == null ? null : k.expiresAt,
          allowedHours: k.allowedHours == null ? null : k.allowedHours,
          creditPerHour: k.creditPerHour == null ? null : k.creditPerHour,
          creditPerDay: k.creditPerDay == null ? null : k.creditPerDay,
          creditTotal: k.creditTotal == null ? null : k.creditTotal,
          requestsPerHour: k.requestsPerHour == null ? null : k.requestsPerHour,
          requestsPerDay: k.requestsPerDay == null ? null : k.requestsPerDay,
          requestsTotal: k.requestsTotal == null ? null : k.requestsTotal,
          tokensPerHour: k.tokensPerHour == null ? null : k.tokensPerHour,
          tokensPerDay: k.tokensPerDay == null ? null : k.tokensPerDay,
          tokensTotal: k.tokensTotal == null ? null : k.tokensTotal,
          allowedModels: k.allowedModels == null ? null : k.allowedModels,
          defaultModel: k.defaultModel == null ? null : k.defaultModel,
        };
        fetch(URL_SAVE, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
          .then((r) => r.json().then((j) => ({ ok: r.ok, j })))
          .then(({ ok, j }) => {
            if (!ok) throw new Error((j && j.error) || 'save failed');
            return load();
          })
          .catch((e) => setErr(String((e && e.message) || e)))
          .then(() => setBusy(false));
      }

      const keys = (snap && snap.keys) || [];
      const models = (snap && snap.models) || [];
      const gw = (snap && snap.gateway) || {};
      const nowMs = Date.now();

      function field(label, node) {
        return h('div', { style: S.row, key: label }, h('div', { style: S.label }, label), node);
      }

      function textInput(value, onChange, placeholder, type) {
        // time / datetime-local 也是原生控件，同样需要 colorScheme，
        // 否则它的内部子控件（时钟图标、日历面板）在深色下会看不清。
        const t = type || 'text';
        const isNative = t === 'time' || t === 'date' || t === 'datetime-local' || t === 'month';
        const nc = isNative ? nativeControlColors() : null;
        return h('input', {
          type: t,
          value: value,
          placeholder: placeholder || '',
          style: isNative
            ? Object.assign({}, S.input, { colorScheme: nc.scheme, color: nc.fg })
            : S.input,
          disabled: busy,
          onChange: (e) => onChange(e.target.value),
        });
      }

      /** 三列限额输入：小时 / 每日 / 总量。 */
      function limitRow(label, prefix, form, setForm) {
        const onSet = (k) => (v) => setForm(Object.assign({}, form, { [k]: v }));
        return h(
          'div',
          { style: S.row, key: label },
          h('div', { style: S.label }, label),
          h(
            'div',
            { style: { display: 'flex', gap: 6, flex: 1 } },
            h('div', { style: { flex: 1 } }, textInput(form[prefix + 'PerHour'], onSet(prefix + 'PerHour'), '每小时')),
            h('div', { style: { flex: 1 } }, textInput(form[prefix + 'PerDay'], onSet(prefix + 'PerDay'), '每天')),
            h('div', { style: { flex: 1 } }, textInput(form[prefix + 'Total'], onSet(prefix + 'Total'), '总量'))
          )
        );
      }

      /** 编辑表单：新建和修改共用。 */
      function renderForm(ed) {
        const f = ed.form;
        const setForm = (nf) => setEditing({ key: ed.key, form: nf, isNew: ed.isNew });
        const patch = (k) => (v) => setForm(Object.assign({}, f, { [k]: v }));

        return h(
          'div',
          { style: Object.assign({}, S.card, { borderColor: '#4f8ef7' }) },
          h(
            'div',
            { style: { fontWeight: 600, marginBottom: 8, fontSize: 13 } },
            ed.isNew ? '新增 API Key' : '编辑 Key'
          ),

          field('备注名', textInput(f.name, patch('name'), '例如：客厅笔记本')),
          ed.isNew
            ? h('div', { style: Object.assign({}, S.small, { marginBottom: 6 }) }, 'Key 保存后自动生成')
            : field(
                'Key',
                h('div', { style: Object.assign({}, S.mono, { opacity: 0.7, wordBreak: 'break-all' }) }, f.key)
              ),

          field(
            '启用',
            h('input', {
              type: 'checkbox',
              checked: f.enabled,
              disabled: busy,
              onChange: (e) => patch('enabled')(e.target.checked),
            })
          ),

          field('过期时间', textInput(f.expiresAt, patch('expiresAt'), '留空 = 永久', 'datetime-local')),

          h('hr', { style: { opacity: 0.12, margin: '8px 0' } }),
          h('div', { style: Object.assign({}, S.small, { marginBottom: 4 }) }, '使用时段'),

          h(
            'div',
            { style: S.row },
            h(
              'label',
              { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 } },
              h('input', {
                type: 'checkbox',
                checked: f.useHours,
                disabled: busy,
                onChange: (e) => patch('useHours')(e.target.checked),
              }),
              '限制时段'
            ),
            f.useHours
              ? h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 4, flex: 1 } },
                  h('div', { style: { width: 96 } }, textInput(f.hourStart, patch('hourStart'), '09:00', 'time')),
                  h('span', { style: S.small }, '至'),
                  h('div', { style: { width: 96 } }, textInput(f.hourEnd, patch('hourEnd'), '18:00', 'time'))
                )
              : h('span', { style: S.small }, '全天可用')
          ),

          h('hr', { style: { opacity: 0.12, margin: '8px 0' } }),
          h('div', { style: Object.assign({}, S.small, { marginBottom: 4 }) }, '限额（留空 = 不限；单位：积分 / 次 / token）'),

          limitRow('积分', 'credit', f, setForm),
          limitRow('请求次数', 'requests', f, setForm),
          limitRow('Token', 'tokens', f, setForm),

          h('hr', { style: { opacity: 0.12, margin: '8px 0' } }),
          h('div', { style: Object.assign({}, S.small, { marginBottom: 4 }) }, '可用模型'),
          h(
            'div',
            { style: { display: 'flex', flexWrap: 'wrap', gap: '4px 12px', marginBottom: 6 } },
            h(
              'label',
              { style: { display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 } },
              h('input', {
                type: 'checkbox',
                checked: !f.allowedModels,
                disabled: busy,
                onChange: (e) => patch('allowedModels')(e.target.checked ? null : []),
              }),
              '全部模型'
            ),
            f.allowedModels
              ? models.map((m) =>
                  h(
                    'label',
                    { key: m.id, style: { display: 'flex', alignItems: 'center', gap: 4, fontSize: 11 } },
                    h('input', {
                      type: 'checkbox',
                      checked: f.allowedModels.indexOf(m.id) !== -1,
                      disabled: busy,
                      onChange: (e) => {
                        const cur = f.allowedModels || [];
                        const next = e.target.checked
                          ? cur.concat([m.id])
                          : cur.filter((x) => x !== m.id);
                        patch('allowedModels')(next);
                      },
                    }),
                    m.id
                  )
                )
              : null
          ),

          (function renderDefaultModel() {
            // 原生 select 的下拉列表由系统绘制，必须显式给 colorScheme + option 配色，
            // 否则深色主题下会出现「白底白字」（用户实测踩过）。
            const nc = nativeControlColors();
            return field(
              '默认模型',
              h(
                'select',
                {
                  value: f.defaultModel,
                  disabled: busy,
                  style: Object.assign({}, S.input, {
                    colorScheme: nc.scheme,
                    backgroundColor: nc.bg,
                    color: nc.fg,
                  }),
                  onChange: (e) => patch('defaultModel')(e.target.value),
                },
                h('option', { value: '', style: { backgroundColor: nc.bg, color: nc.fg } }, '（用网关默认）'),
                models.map((m) =>
                  h(
                    'option',
                    { key: m.id, value: m.id, style: { backgroundColor: nc.bg, color: nc.fg } },
                    m.id
                  )
                )
              )
            );
          })(),

          h(
            'div',
            { style: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 10 } },
            h(
              'button',
              { style: S.btn, disabled: busy, onClick: () => setEditing(null) },
              '取消'
            ),
            h(
              'button',
              { style: S.btnPrimary, disabled: busy, onClick: () => save(f, ed.isNew) },
              busy ? '保存中…' : '保存'
            )
          )
        );
      }

      /** 一个 Key 的展示行。 */
      function renderKey(k) {
        const st = k.status || { available: true };
        const used = k.used || {};
        const hour = used.hourBucket && used.hourBucket.atMs === Math.floor(nowMs / 3600000) * 3600000 ? used.hourBucket : null;
        const today = used.day === new Date(nowMs).toDateString() ? used : null;
        const retry = st.available ? null : humanize(st.retryAtMs, nowMs);

        const dotColor = st.available ? (k.enabled ? '#30a46c' : '#888') : '#e5484d';

        return h(
          'div',
          { key: k.key, style: S.card },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 } },
            h('span', { style: { color: dotColor, fontSize: 14, lineHeight: 1 } }, '●'),
            h('span', { style: { fontWeight: 600, fontSize: 13 } }, k.name || '(未命名)'),
            k.enabled ? null : h('span', { style: Object.assign({}, S.small, { color: '#888' }) }, '已停用'),
            k.allowedHours && k.allowedHours.length
              ? h('span', { style: Object.assign({}, S.small, { color: '#4f8ef7' }) },
                  k.allowedHours.map((w) => w.start + '-' + w.end).join(','))
              : null,
            h('div', { style: { flex: 1 } }),
            h('button', {
              style: S.btnAccent,
              disabled: busy,
              title: '生成这个 Key 的客户端配置提示词并复制',
              onClick: () => {
                const text = buildPrompt(k, models, gw);
                copyText(text).then((ok) => {
                  setCopied(ok ? k.key : '');
                  setTimeout(() => setCopied(''), 2000);
                });
              },
            }, copied === k.key ? '✓ 已复制' : '复制配置'),
            h('button', {
              style: k.enabled === false ? S.btnPrimary : S.btn,
              disabled: busy,
              title: k.enabled === false
                ? '恢复这个 Key，让它重新能调网关'
                : '停用这个 Key：网关立刻按 403 拒绝，随时可以再点回来，限额和用量都不变',
              onClick: () => toggleEnable(k),
            }, k.enabled === false ? '启用' : '停用'),
            h('button', { style: S.btn, disabled: busy, onClick: () => setEditing({ key: k.key, form: formOf(k), isNew: false }) }, '编辑'),
            h('button', { style: S.btnDanger, disabled: busy, onClick: () => remove(k.key) }, '删除')
          ),

          h('div', { style: Object.assign({}, S.mono, { opacity: 0.55, marginBottom: 6, wordBreak: 'break-all' }) }, k.key),

          // 超限提示
          st.available
            ? null
            : h(
                'div',
                {
                  style: {
                    background: 'rgba(229,72,77,.12)',
                    border: '1px solid rgba(229,72,77,.35)',
                    borderRadius: 4,
                    padding: '5px 8px',
                    marginBottom: 6,
                    fontSize: 11,
                    color: '#e5484d',
                  },
                },
                '⚠ ' + st.reason,
                retry ? h('div', { style: { marginTop: 2, opacity: 0.85 } }, '预计恢复：' + retry.text) : null
              ),

          h(
            'div',
            { style: { display: 'flex', flexWrap: 'wrap', gap: '2px 14px', fontSize: 11, opacity: 0.8 } },
            h('span', null, '本小时 积分 ' + fmtNum(hour ? hour.credits : 0) + ' / ' + fmtNum(k.creditPerHour) +
              '　次 ' + fmtNum(hour ? hour.requests : 0) + ' / ' + fmtNum(k.requestsPerHour)),
            h('span', null, '今日 积分 ' + fmtNum(today ? today.credits : 0) + ' / ' + fmtNum(k.creditPerDay) +
              '　次 ' + fmtNum(today ? today.requests : 0) + ' / ' + fmtNum(k.requestsPerDay)),
            h('span', null, '总量 积分 ' + fmtNum(used.creditsTotal) + ' / ' + fmtNum(k.creditTotal) +
              '　次 ' + fmtNum(used.requestsTotal) + ' / ' + fmtNum(k.requestsTotal)),
            used.lastUsedAt
              ? h('span', { style: { opacity: 0.6 } }, '最后使用 ' + new Date(used.lastUsedAt).toLocaleString('zh-CN'))
              : h('span', { style: { opacity: 0.5 } }, '从未使用')
          ),

          k.allowedModels
            ? h(
                'div',
                { style: Object.assign({}, S.small, { marginTop: 4 }) },
                '仅允许：' + (k.allowedModels.length ? k.allowedModels.join(', ') : '（无，全部禁用）')
              )
            : null
        );
      }

      // ---- view: summary ----
      if (view === 'summary') {
        const total = keys.length;
        const blocked = keys.filter((k) => k.status && !k.status.available).length;
        return h(
          'span',
          null,
          (alive && alive.alive ? '● 运行中' : '○ 未运行') +
            '　' + total + ' 个 Key' +
            (blocked > 0 ? '　' + blocked + ' 个超限' : '')
        );
      }

      if (!snap && !err) return h('div', { style: { padding: 12, opacity: 0.6 } }, '读取中…');

      const gwAlive = alive && alive.alive;

      return h(
        'div',
        { style: { padding: '4px 0 12px' } },

        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10, fontSize: 12 } },
          h('span', { style: { color: gwAlive ? '#30a46c' : '#e5484d', fontWeight: 600 } },
            gwAlive ? '● 网关运行中' : '○ 网关未运行'),
          gwAlive
            ? h('span', { style: S.small }, alive.accounts + ' 个账号可用　端口 ' + alive.port)
            : h('span', { style: S.small }, '请先启动 gateway.cjs'),
          h('div', { style: { flex: 1 } }),
          h('button', {
            style: S.btnPrimary,
            disabled: busy,
            onClick: () =>
              setEditing({ key: '', form: emptyForm(gw.defaultModel || (models[0] && models[0].id)), isNew: true }),
          }, '+ 新增 Key')
        ),

        err
          ? h(
              'div',
              { style: { color: '#e5484d', fontSize: 12, marginBottom: 8 } },
              err
            )
          : null,

        !gw.filesExist
          ? h('div', { style: Object.assign({}, S.small, { marginBottom: 8 }) },
              '提示：还没找到 ' + (gw.root || '网关目录') + '/keys.json，保存一个 Key 后会自动创建')
          : null,

        editing && editing.isNew ? renderForm(editing) : null,

        keys.length === 0
          ? h('div', { style: Object.assign({}, S.small, { padding: '8px 0' }) }, '还没有 API Key，点右上角新增。')
          : keys.map((k) =>
              editing && !editing.isNew && editing.key === k.key
                ? renderForm(editing)
                : renderKey(Object.assign({}, k, { status: k.status || { available: true } }))
            ),

        h(
          'div',
          { style: Object.assign({}, S.small, { marginTop: 10, lineHeight: 1.7 }) },
          h('div', null, '客户端里填：'),
          h('div', { style: S.mono }, 'Base URL：http://127.0.0.1:' + (gw.port || 8787) + '/v1'),
          h('div', { style: S.mono }, '局域网：http://<本机IP>:' + (gw.port || 8787) + '/v1'),
          h('div', { style: { opacity: 0.7, marginTop: 4 } },
            '限额留空 = 不限。改完保存即时生效，网关无需重启。')
        )
      );
    }

    exports.name = 'workbuddy-gateway-ui-client';
    exports.inject = ['slots'];

    exports.apply = function apply(ctx) {
      const slots = ctx && ctx.slots;
      if (!slots || typeof slots.inject !== 'function') {
        console.error('[dsh-workbuddy-gateway-ui] slots service unavailable');
        return;
      }

      const registerCard = function (slotName, key) {
        try {
          return slots.inject(slotName, function () {
            return slots.register({ name: slotName, key: key, priority: 10 }, Card);
          });
        } catch (e) {
          console.error('[dsh-workbuddy-gateway-ui] register failed ' + slotName + '#' + key, e);
          return undefined;
        }
      };

      const disposers = [];
      for (const k of CARD_KEYS) {
        const d1 = registerCard('plugins.bundle.config', k);
        if (d1) disposers.push(d1);
        const d2 = registerCard('plugins.row.config', k + '#' + k);
        if (d2) disposers.push(d2);
      }

      ctx.effect(function () {
        return function () {
          for (const d of disposers) {
            try { d(); } catch (e) { /* ignore */ }
          }
        };
      });
    };

    return module.exports;
  },
});
