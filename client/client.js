/**
 * dsh-db-console · 浏览器半区
 *
 * 单文件、无构建：`window.__ModuleLoader__.load` 包裹的 IIFE，factory(require) 里取 React，
 * 通过 DSH 内置右侧栏注册页面：`ctx.sidebarRightTabs.register` 声明页签类型（id: dsh-db-console），
 * `ctx.slots.register` 提供正文与标题；「开始」页的入口卡由 definition.guide 自动生成。
 *
 * 界面与样式体系对齐 dsh-db-tool（.dbt-* → 本插件的 .dbc-*，前缀不同以免互相污染）：
 * 变量挂根节点、深色为默认、浅色走 prefers-color-scheme、强调色取宿主 --dsh-accent；
 * 页签是等宽 button + pill 激活态；面板用 card 分组；按钮/输入框/表格走同一套 token。
 *
 * 连接目录是一棵经典树控件（PL/SQL Developer 观感）：分组可嵌套、可拖动排序，
 * 插入线表示落点；每条连接对应工作区内的一个独立 Python 脚本，编辑按钮直接打开该脚本。
 * 连接选择器在 SQL/浏览页内（顶栏只放页签），与 dsh-db-tool 一致。
 */
;(() => {
  function makeFactory() {
    return (require) => {
      const module = { exports: {} }
      const react = require('react')
      const { useCallback, useEffect, useRef, useState } = react
      /** jsx 简写：createElement(type, props, ...children)。 */
      const h = react.createElement

      const API = '/dsh-db-console/api'

      /** 调 host API；workspace 让服务端知道操作哪个工作区（多工作区互不串）。 */
      async function callApi(path, body, workspace) {
        let url = API + path
        if (workspace) url += (url.includes('?') ? '&' : '?') + 'workspace=' + encodeURIComponent(workspace)
        const payload = workspace && body !== undefined ? { ...body, workspace } : body
        const response = await fetch(url, {
          method: payload === undefined ? 'GET' : 'POST',
          headers: payload === undefined ? undefined : { 'content-type': 'application/json' },
          body: payload === undefined ? undefined : JSON.stringify(payload),
        })
        const text = await response.text()
        try {
          return JSON.parse(text)
        } catch {
          throw new Error('接口返回的不是 JSON（HTTP ' + response.status + '）')
        }
      }

      /** 数据库圆柱图标（跟随主题色，纯内联 SVG）。 */
      function DbIcon(props) {
        const size = props?.size ?? 16
        return h(
          'svg',
          {
            width: size,
            height: size,
            viewBox: '0 0 24 24',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.6,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            'aria-hidden': 'true',
          },
          h('ellipse', { cx: 12, cy: 5.5, rx: 7.5, ry: 3 }),
          h('path', { d: 'M4.5 5.5v13c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3v-13' }),
          h('path', { d: 'M4.5 12c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3' }),
        )
      }

      /**
       * 树控件图标（PL/SQL Developer 那种观感：文件夹 + 连接）。
       * 纯内联 SVG、currentColor，跟随主题色，不用 emoji。
       */
      function FolderIcon(props) {
        const size = props?.size ?? 12
        return h(
          'svg',
          {
            width: size,
            height: size,
            viewBox: '0 0 16 16',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.4,
            strokeLinejoin: 'round',
            'aria-hidden': 'true',
          },
          h('path', { d: 'M1.5 12.5V3.5h4.2l1.4 1.6h7.4v7.4z' }),
        )
      }

      /**
       * 各库种徽标的底色（品牌色）。
       * 图形是自己画的简化剪影 —— 不引官方素材，只求 14px 下一眼认出是哪一家。
       */
      /**
       * 库种图形：透明底 + 单色（品牌色）。
       *
       * 不用彩色方块底 —— 面板里更干净，深浅主题都能用，也方便做成「线稿」感。
       * PostgreSQL / MariaDB 用 Simple Icons 的官方单色图形（CC0）；
       * MySQL 是用户提供的线稿描出来的轮廓；达梦是自绘的椭圆 + 波浪。
       */
      const KIND_BADGE = {
        // Oracle：Simple Icons 官方单色图形（viewBox 24），品牌红填充
        oracle: {
          color: '#c74634',
          label: 'Oracle',
          d: 'M16.412 4.412h-8.82a7.588 7.588 0 0 0-.008 15.176h8.828a7.588 7.588 0 0 0 0-15.176zm-.193 12.502H7.786a4.915 4.915 0 0 1 0-9.828h8.433a4.914 4.914 0 1 1 0 9.828z',
        },
        // MySQL：官方图形带「MySQL」词标，14px 下糊成一团，改用海豚线稿（线宽与其它描边图标一致）
        mysql: { color: '#0a84ff', label: 'MySQL', stroke: true },
        mariadb: { color: '#b98a5e', label: 'MariaDB', d: 'M23.157 4.412c-.676.284-.79.31-1.673.372-.65.045-.757.057-1.212.209-.75.246-1.395.75-2.02 1.59-.296.398-1.249 1.913-1.249 1.988 0 .057-.65.998-.915 1.32-.574.713-1.08 1.079-2.14 1.59-.77.36-1.224.524-4.102 1.477-1.073.353-2.133.738-2.367.864-.852.449-1.515 1.036-2.203 1.938-1.003 1.32-.972 1.313-3.042.947a12.264 12.264 0 0 0-.675-.063c-.644-.05-1.023.044-1.332.334L0 17.193l.177.088c.094.05.353.234.561.398.215.17.461.347.55.391.088.044.17.088.183.101.012.013-.089.17-.228.353-.435.581-.593.871-.574 1.048.019.164.032.17.43.17.517-.006.826-.056 1.261-.208.65-.233 2.058-.94 2.784-1.4.776-.5 1.717-.998 1.956-1.042.082-.02.354-.07.594-.114.58-.107 1.464-.095 2.587.05.108.013.373.045.6.064.227.025.43.057.454.076.026.012.474.037.998.056.934.026 1.104.007 1.3-.189.126-.133.385-.631.498-.985.209-.643.417-.921.366-.492-.113.966-.322 1.692-.713 2.411-.259.499-.663 1.092-.934 1.395-.322.347-.315.36.088.315.619-.063 1.471-.397 2.096-.82.827-.562 1.647-1.691 2.19-3.03.107-.27.22-.22.183.083-.013.094-.038.315-.057.498l-.031.328.353-.202c.833-.48 1.414-1.262 2.127-2.884.227-.518.877-2.922 1.073-3.976a9.64 9.64 0 0 1 .271-1.042c.127-.429.196-.555.48-.858.183-.19.625-.555.978-.808.72-.505.953-.75 1.187-1.205.208-.417.284-1.13.132-1.357-.132-.202-.284-.196-.763.006Z' },
        postgres: { color: '#4a8fd4', label: 'PostgreSQL', d: 'M23.5594 14.7228a.5269.5269 0 0 0-.0563-.1191c-.139-.2632-.4768-.3418-1.0074-.2321-1.6533.3411-2.2935.1312-2.5256-.0191 1.342-2.0482 2.445-4.522 3.0411-6.8297.2714-1.0507.7982-3.5237.1222-4.7316a1.5641 1.5641 0 0 0-.1509-.235C21.6931.9086 19.8007.0248 17.5099.0005c-1.4947-.0158-2.7705.3461-3.1161.4794a9.449 9.449 0 0 0-.5159-.0816 8.044 8.044 0 0 0-1.3114-.1278c-1.1822-.0184-2.2038.2642-3.0498.8406-.8573-.3211-4.7888-1.645-7.2219.0788C.9359 2.1526.3086 3.8733.4302 6.3043c.0409.818.5069 3.334 1.2423 5.7436.4598 1.5065.9387 2.7019 1.4334 3.582.553.9942 1.1259 1.5933 1.7143 1.7895.4474.1491 1.1327.1441 1.8581-.7279.8012-.9635 1.5903-1.8258 1.9446-2.2069.4351.2355.9064.3625 1.39.3772a.0569.0569 0 0 0 .0004.0041 11.0312 11.0312 0 0 0-.2472.3054c-.3389.4302-.4094.5197-1.5002.7443-.3102.064-1.1344.2339-1.1464.8115-.0025.1224.0329.2309.0919.3268.2269.4231.9216.6097 1.015.6331 1.3345.3335 2.5044.092 3.3714-.6787-.017 2.231.0775 4.4174.3454 5.0874.2212.5529.7618 1.9045 2.4692 1.9043.2505 0 .5263-.0291.8296-.0941 1.7819-.3821 2.5557-1.1696 2.855-2.9059.1503-.8707.4016-2.8753.5388-4.1012.0169-.0703.0357-.1207.057-.1362.0007-.0005.0697-.0471.4272.0307a.3673.3673 0 0 0 .0443.0068l.2539.0223.0149.001c.8468.0384 1.9114-.1426 2.5312-.4308.6438-.2988 1.8057-1.0323 1.5951-1.6698zM2.371 11.8765c-.7435-2.4358-1.1779-4.8851-1.2123-5.5719-.1086-2.1714.4171-3.6829 1.5623-4.4927 1.8367-1.2986 4.8398-.5408 6.108-.13-.0032.0032-.0066.0061-.0098.0094-2.0238 2.044-1.9758 5.536-1.9708 5.7495-.0002.0823.0066.1989.0162.3593.0348.5873.0996 1.6804-.0735 2.9184-.1609 1.1504.1937 2.2764.9728 3.0892.0806.0841.1648.1631.2518.2374-.3468.3714-1.1004 1.1926-1.9025 2.1576-.5677.6825-.9597.5517-1.0886.5087-.3919-.1307-.813-.5871-1.2381-1.3223-.4796-.839-.9635-2.0317-1.4155-3.5126zm6.0072 5.0871c-.1711-.0428-.3271-.1132-.4322-.1772.0889-.0394.2374-.0902.4833-.1409 1.2833-.2641 1.4815-.4506 1.9143-1.0002.0992-.126.2116-.2687.3673-.4426a.3549.3549 0 0 0 .0737-.1298c.1708-.1513.2724-.1099.4369-.0417.156.0646.3078.26.3695.4752.0291.1016.0619.2945-.0452.4444-.9043 1.2658-2.2216 1.2494-3.1676 1.0128zm2.094-3.988-.0525.141c-.133.3566-.2567.6881-.3334 1.003-.6674-.0021-1.3168-.2872-1.8105-.8024-.6279-.6551-.9131-1.5664-.7825-2.5004.1828-1.3079.1153-2.4468.079-3.0586-.005-.0857-.0095-.1607-.0122-.2199.2957-.2621 1.6659-.9962 2.6429-.7724.4459.1022.7176.4057.8305.928.5846 2.7038.0774 3.8307-.3302 4.7363-.084.1866-.1633.3629-.2311.5454zm7.3637 4.5725c-.0169.1768-.0358.376-.0618.5959l-.146.4383a.3547.3547 0 0 0-.0182.1077c-.0059.4747-.054.6489-.115.8693-.0634.2292-.1353.4891-.1794 1.0575-.11 1.4143-.8782 2.2267-2.4172 2.5565-1.5155.3251-1.7843-.4968-2.0212-1.2217a6.5824 6.5824 0 0 0-.0769-.2266c-.2154-.5858-.1911-1.4119-.1574-2.5551.0165-.5612-.0249-1.9013-.3302-2.6462.0044-.2932.0106-.5909.019-.8918a.3529.3529 0 0 0-.0153-.1126 1.4927 1.4927 0 0 0-.0439-.208c-.1226-.4283-.4213-.7866-.7797-.9351-.1424-.059-.4038-.1672-.7178-.0869.067-.276.1831-.5875.309-.9249l.0529-.142c.0595-.16.134-.3257.213-.5012.4265-.9476 1.0106-2.2453.3766-5.1772-.2374-1.0981-1.0304-1.6343-2.2324-1.5098-.7207.0746-1.3799.3654-1.7088.5321a5.6716 5.6716 0 0 0-.1958.1041c.0918-1.1064.4386-3.1741 1.7357-4.4823a4.0306 4.0306 0 0 1 .3033-.276.3532.3532 0 0 0 .1447-.0644c.7524-.5706 1.6945-.8506 2.802-.8325.4091.0067.8017.0339 1.1742.081 1.939.3544 3.2439 1.4468 4.0359 2.3827.8143.9623 1.2552 1.9315 1.4312 2.4543-1.3232-.1346-2.2234.1268-2.6797.779-.9926 1.4189.543 4.1729 1.2811 5.4964.1353.2426.2522.4522.2889.5413.2403.5825.5515.9713.7787 1.2552.0696.087.1372.1714.1885.245-.4008.1155-1.1208.3825-1.0552 1.717-.0123.1563-.0423.4469-.0834.8148-.0461.2077-.0702.4603-.0994.7662zm.8905-1.6211c-.0405-.8316.2691-.9185.5967-1.0105a2.8566 2.8566 0 0 0 .135-.0406 1.202 1.202 0 0 0 .1342.103c.5703.3765 1.5823.4213 3.0068.1344-.2016.1769-.5189.3994-.9533.6011-.4098.1903-1.0957.333-1.7473.3636-.7197.0336-1.0859-.0807-1.1721-.151zm.5695-9.2712c-.0059.3508-.0542.6692-.1054 1.0017-.055.3576-.112.7274-.1264 1.1762-.0142.4368.0404.8909.0932 1.3301.1066.887.216 1.8003-.2075 2.7014a3.5272 3.5272 0 0 1-.1876-.3856c-.0527-.1276-.1669-.3326-.3251-.6162-.6156-1.1041-2.0574-3.6896-1.3193-4.7446.3795-.5427 1.3408-.5661 2.1781-.463zm.2284 7.0137a12.3762 12.3762 0 0 0-.0853-.1074l-.0355-.0444c.7262-1.1995.5842-2.3862.4578-3.4385-.0519-.4318-.1009-.8396-.0885-1.2226.0129-.4061.0666-.7543.1185-1.0911.0639-.415.1288-.8443.1109-1.3505.0134-.0531.0188-.1158.0118-.1902-.0457-.4855-.5999-1.938-1.7294-3.253-.6076-.7073-1.4896-1.4972-2.6889-2.0395.5251-.1066 1.2328-.2035 2.0244-.1859 2.0515.0456 3.6746.8135 4.8242 2.2824a.908.908 0 0 1 .0667.1002c.7231 1.3556-.2762 6.2751-2.9867 10.5405zm-8.8166-6.1162c-.025.1794-.3089.4225-.6211.4225a.5821.5821 0 0 1-.0809-.0056c-.1873-.026-.3765-.144-.5059-.3156-.0458-.0605-.1203-.178-.1055-.2844.0055-.0401.0261-.0985.0925-.1488.1182-.0894.3518-.1226.6096-.0867.3163.0441.6426.1938.6113.4186zm7.9305-.4114c.0111.0792-.049.201-.1531.3102-.0683.0717-.212.1961-.4079.2232a.5456.5456 0 0 1-.075.0052c-.2935 0-.5414-.2344-.5607-.3717-.024-.1765.2641-.3106.5611-.352.297-.0414.6111.0088.6356.1851z' },
        postgresql: { color: '#4a8fd4', label: 'PostgreSQL', d: 'M23.5594 14.7228a.5269.5269 0 0 0-.0563-.1191c-.139-.2632-.4768-.3418-1.0074-.2321-1.6533.3411-2.2935.1312-2.5256-.0191 1.342-2.0482 2.445-4.522 3.0411-6.8297.2714-1.0507.7982-3.5237.1222-4.7316a1.5641 1.5641 0 0 0-.1509-.235C21.6931.9086 19.8007.0248 17.5099.0005c-1.4947-.0158-2.7705.3461-3.1161.4794a9.449 9.449 0 0 0-.5159-.0816 8.044 8.044 0 0 0-1.3114-.1278c-1.1822-.0184-2.2038.2642-3.0498.8406-.8573-.3211-4.7888-1.645-7.2219.0788C.9359 2.1526.3086 3.8733.4302 6.3043c.0409.818.5069 3.334 1.2423 5.7436.4598 1.5065.9387 2.7019 1.4334 3.582.553.9942 1.1259 1.5933 1.7143 1.7895.4474.1491 1.1327.1441 1.8581-.7279.8012-.9635 1.5903-1.8258 1.9446-2.2069.4351.2355.9064.3625 1.39.3772a.0569.0569 0 0 0 .0004.0041 11.0312 11.0312 0 0 0-.2472.3054c-.3389.4302-.4094.5197-1.5002.7443-.3102.064-1.1344.2339-1.1464.8115-.0025.1224.0329.2309.0919.3268.2269.4231.9216.6097 1.015.6331 1.3345.3335 2.5044.092 3.3714-.6787-.017 2.231.0775 4.4174.3454 5.0874.2212.5529.7618 1.9045 2.4692 1.9043.2505 0 .5263-.0291.8296-.0941 1.7819-.3821 2.5557-1.1696 2.855-2.9059.1503-.8707.4016-2.8753.5388-4.1012.0169-.0703.0357-.1207.057-.1362.0007-.0005.0697-.0471.4272.0307a.3673.3673 0 0 0 .0443.0068l.2539.0223.0149.001c.8468.0384 1.9114-.1426 2.5312-.4308.6438-.2988 1.8057-1.0323 1.5951-1.6698zM2.371 11.8765c-.7435-2.4358-1.1779-4.8851-1.2123-5.5719-.1086-2.1714.4171-3.6829 1.5623-4.4927 1.8367-1.2986 4.8398-.5408 6.108-.13-.0032.0032-.0066.0061-.0098.0094-2.0238 2.044-1.9758 5.536-1.9708 5.7495-.0002.0823.0066.1989.0162.3593.0348.5873.0996 1.6804-.0735 2.9184-.1609 1.1504.1937 2.2764.9728 3.0892.0806.0841.1648.1631.2518.2374-.3468.3714-1.1004 1.1926-1.9025 2.1576-.5677.6825-.9597.5517-1.0886.5087-.3919-.1307-.813-.5871-1.2381-1.3223-.4796-.839-.9635-2.0317-1.4155-3.5126zm6.0072 5.0871c-.1711-.0428-.3271-.1132-.4322-.1772.0889-.0394.2374-.0902.4833-.1409 1.2833-.2641 1.4815-.4506 1.9143-1.0002.0992-.126.2116-.2687.3673-.4426a.3549.3549 0 0 0 .0737-.1298c.1708-.1513.2724-.1099.4369-.0417.156.0646.3078.26.3695.4752.0291.1016.0619.2945-.0452.4444-.9043 1.2658-2.2216 1.2494-3.1676 1.0128zm2.094-3.988-.0525.141c-.133.3566-.2567.6881-.3334 1.003-.6674-.0021-1.3168-.2872-1.8105-.8024-.6279-.6551-.9131-1.5664-.7825-2.5004.1828-1.3079.1153-2.4468.079-3.0586-.005-.0857-.0095-.1607-.0122-.2199.2957-.2621 1.6659-.9962 2.6429-.7724.4459.1022.7176.4057.8305.928.5846 2.7038.0774 3.8307-.3302 4.7363-.084.1866-.1633.3629-.2311.5454zm7.3637 4.5725c-.0169.1768-.0358.376-.0618.5959l-.146.4383a.3547.3547 0 0 0-.0182.1077c-.0059.4747-.054.6489-.115.8693-.0634.2292-.1353.4891-.1794 1.0575-.11 1.4143-.8782 2.2267-2.4172 2.5565-1.5155.3251-1.7843-.4968-2.0212-1.2217a6.5824 6.5824 0 0 0-.0769-.2266c-.2154-.5858-.1911-1.4119-.1574-2.5551.0165-.5612-.0249-1.9013-.3302-2.6462.0044-.2932.0106-.5909.019-.8918a.3529.3529 0 0 0-.0153-.1126 1.4927 1.4927 0 0 0-.0439-.208c-.1226-.4283-.4213-.7866-.7797-.9351-.1424-.059-.4038-.1672-.7178-.0869.067-.276.1831-.5875.309-.9249l.0529-.142c.0595-.16.134-.3257.213-.5012.4265-.9476 1.0106-2.2453.3766-5.1772-.2374-1.0981-1.0304-1.6343-2.2324-1.5098-.7207.0746-1.3799.3654-1.7088.5321a5.6716 5.6716 0 0 0-.1958.1041c.0918-1.1064.4386-3.1741 1.7357-4.4823a4.0306 4.0306 0 0 1 .3033-.276.3532.3532 0 0 0 .1447-.0644c.7524-.5706 1.6945-.8506 2.802-.8325.4091.0067.8017.0339 1.1742.081 1.939.3544 3.2439 1.4468 4.0359 2.3827.8143.9623 1.2552 1.9315 1.4312 2.4543-1.3232-.1346-2.2234.1268-2.6797.779-.9926 1.4189.543 4.1729 1.2811 5.4964.1353.2426.2522.4522.2889.5413.2403.5825.5515.9713.7787 1.2552.0696.087.1372.1714.1885.245-.4008.1155-1.1208.3825-1.0552 1.717-.0123.1563-.0423.4469-.0834.8148-.0461.2077-.0702.4603-.0994.7662zm.8905-1.6211c-.0405-.8316.2691-.9185.5967-1.0105a2.8566 2.8566 0 0 0 .135-.0406 1.202 1.202 0 0 0 .1342.103c.5703.3765 1.5823.4213 3.0068.1344-.2016.1769-.5189.3994-.9533.6011-.4098.1903-1.0957.333-1.7473.3636-.7197.0336-1.0859-.0807-1.1721-.151zm.5695-9.2712c-.0059.3508-.0542.6692-.1054 1.0017-.055.3576-.112.7274-.1264 1.1762-.0142.4368.0404.8909.0932 1.3301.1066.887.216 1.8003-.2075 2.7014a3.5272 3.5272 0 0 1-.1876-.3856c-.0527-.1276-.1669-.3326-.3251-.6162-.6156-1.1041-2.0574-3.6896-1.3193-4.7446.3795-.5427 1.3408-.5661 2.1781-.463zm.2284 7.0137a12.3762 12.3762 0 0 0-.0853-.1074l-.0355-.0444c.7262-1.1995.5842-2.3862.4578-3.4385-.0519-.4318-.1009-.8396-.0885-1.2226.0129-.4061.0666-.7543.1185-1.0911.0639-.415.1288-.8443.1109-1.3505.0134-.0531.0188-.1158.0118-.1902-.0457-.4855-.5999-1.938-1.7294-3.253-.6076-.7073-1.4896-1.4972-2.6889-2.0395.5251-.1066 1.2328-.2035 2.0244-.1859 2.0515.0456 3.6746.8135 4.8242 2.2824a.908.908 0 0 1 .0667.1002c.7231 1.3556-.2762 6.2751-2.9867 10.5405zm-8.8166-6.1162c-.025.1794-.3089.4225-.6211.4225a.5821.5821 0 0 1-.0809-.0056c-.1873-.026-.3765-.144-.5059-.3156-.0458-.0605-.1203-.178-.1055-.2844.0055-.0401.0261-.0985.0925-.1488.1182-.0894.3518-.1226.6096-.0867.3163.0441.6426.1938.6113.4186zm7.9305-.4114c.0111.0792-.049.201-.1531.3102-.0683.0717-.212.1961-.4079.2232a.5456.5456 0 0 1-.075.0052c-.2935 0-.5414-.2344-.5607-.3717-.024-.1765.2641-.3106.5611-.352.297-.0414.6111.0088.6356.1851z' },
        // 达梦没有公开的单色官方图形，用自绘的椭圆 + 波浪（品牌紫）
        dm: { color: '#7b68ee', label: '达梦 DM', dm: true },
      }

      const KIND_LABELS = {
        oracle: 'Oracle',
        http: 'HTTP SQL 网关（只读）',
      }

      /** 悬浮提示用：库种全名。 */
      const kindLabel = (kind) => {
        const id = String(kind ?? '').toLowerCase()
        return KIND_BADGE[id]?.label ?? KIND_LABELS[id] ?? KIND_LABELS.oracle
      }

      /** MySQL 的海豚轮廓（从用户给的线稿描出来）。 */
      const DOLPHIN_PATH =
        'M1.08 0L1.69 0L2.35 0.19L4.65 1.5L6.53 1.83L8.78 2.63L10.94 3.9L12.77 5.5L14.14 7.09L15.36 8.92L16.53 11.13L17.8 14.04L19.49 14.79L21.42 15.97L22.87 17.14L23.95 18.27L24.0 18.65L23.72 18.97L20.2 19.91L20.99 20.81L23.67 22.92L24.0 23.39L23.95 23.77L23.67 24L23.2 23.91L22.45 23.11L20.52 21.7L19.49 20.62L19.02 19.63L19.12 19.21L19.4 19.02L21.28 18.65L22.54 18.22L21.28 17.1L19.91 16.16L18.18 15.26L17.19 14.89L14.75 9.82L13.62 8.03L12.49 6.62L10.76 4.98L9.3 3.99L7.84 3.29L6.76 2.91L4.27 2.44L2.72 1.46L1.69 0.99L1.08 0.99L0.99 1.08L0.99 1.6L2.72 4.18L2.96 4.74L3.1 5.73L3.76 7.47L4.27 8.45L4.98 9.39L4.88 9.86L4.27 11.13L3.99 12.59L4.04 14.51L4.51 15.83L4.98 16.34L5.21 16.49L5.54 16.49L5.87 15.36L6.01 13.34L6.39 13.01L6.72 13.06L7.0 13.43L7.8 15.36L8.74 16.95L9.53 17.99L10.99 19.4L10.9 19.82L10.38 20.01L9.39 19.26L8.13 17.8L6.86 15.64L6.34 17L5.78 17.47L4.93 17.42L4.27 17.05L3.9 16.67L3.29 15.55L3.01 14.18L3.01 12.63L3.15 11.55L3.9 9.58L3.19 8.55L2.63 7.33L2.16 5.96L1.97 4.88L0.23 2.3L0.0 1.69L0.0 1.08L0.19 0.52L0.52 0.19L1.03 0.05Z'

      /**
       * 连接图标。全部透明底：
       *   oracle → 数据库圆柱（描边跟随 CSS，损坏时变警告色）
       *   http    → 云形（HTTP 通道，不是数据库）
       *   其余   → 品牌色单色图形
       */
      function ConnIcon(props) {
        const size = props?.size ?? 14
        const kind = String(props?.kind ?? 'oracle').toLowerCase()
        const broken = props?.broken === true
        const stroke = 'currentColor'

        // http：云（HTTP 通道，不是数据库）。图形用 Lucide 的通用 cloud（ISC 许可），不自绘
        if (kind === 'http') {
          return h(
            'svg',
            {
              width: size,
              height: size,
              viewBox: '0 0 24 24',
              fill: 'none',
              stroke,
              strokeWidth: 1.6,
              strokeLinecap: 'round',
              strokeLinejoin: 'round',
              'aria-hidden': 'true',
            },
            h('path', { d: 'M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9' }),
          )
        }

        const badge = KIND_BADGE[kind]

        // 未知库种：数据库圆柱
        if (badge === undefined) {
          return h(
            'svg',
            {
              width: size,
              height: size,
              viewBox: '0 0 16 16',
              fill: 'none',
              stroke,
              strokeWidth: 1.4,
              strokeLinecap: 'round',
              'aria-hidden': 'true',
            },
            h('ellipse', { cx: 8, cy: 3.6, rx: 5, ry: 2 }),
            h('path', { d: 'M3 3.6v8.8c0 1.1 2.24 2 5 2s5-.9 5-2V3.6' }),
            h('path', { d: 'M3 8c0 1.1 2.24 2 5 2s5-.9 5-2' }),
          )
        }

        const color = broken ? stroke : badge.color
        const box = { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': 'true' }

        // MySQL：海豚线稿（描边）。线宽 1.2 —— 按 viewBox 等价值应该是 1.8，
        // 但那样墨水总量比 Oracle 圆柱多 19%，肉眼就是偏粗。
        // 用超采样渲染到真实 14px 后逐值对比墨水总量，1.2 只差 +4.2%，最接近。
        // （海豚 path 落在像素上更实，Oracle 多是曲线、抗锯齿把线摊薄了。）
        if (badge.stroke) {
          return h(
            'svg',
            box,
            h('path', {
              d: DOLPHIN_PATH,
              fill: 'none',
              stroke: color,
              strokeWidth: 1.4,
              strokeLinejoin: 'round',
              strokeLinecap: 'round',
            }),
          )
        }

        // 达梦：椭圆 + 波浪（线宽同 MySQL，按墨水总量对齐 Oracle）
        if (badge.dm) {
          return h(
            'svg',
            box,
            h('ellipse', {
              cx: 12,
              cy: 12,
              rx: 9.4,
              ry: 6.1,
              transform: 'rotate(-28 12 12)',
              fill: 'none',
              stroke: color,
              strokeWidth: 1.4,
            }),
            h(
              'g',
              { stroke: color, strokeWidth: 1.3, fill: 'none', strokeLinecap: 'round' },
              h('path', { d: 'M9.2 8.4c1.7 1.9 2.3 4.2 2.1 6.7' }),
              h('path', { d: 'M11.4 7.7c1.7 1.9 2.3 4.2 2.1 6.7' }),
              h('path', { d: 'M13.6 7.1c1.7 1.9 2.3 4.2 2.1 6.7' }),
            ),
          )
        }

        // PostgreSQL / MariaDB：官方单色图形
        return h('svg', box, h('path', { d: badge.d, fill: color }))
      }

      /** 树控件三角箭头（展开时由 CSS 旋转 90°）。 */
      function CaretIcon(props) {
        const size = props?.size ?? 9
        return h(
          'svg',
          { width: size, height: size, viewBox: '0 0 8 8', 'aria-hidden': 'true' },
          h('path', { d: 'M1.5 0.5L6 4 1.5 7.5z', fill: 'currentColor' }),
        )
      }

      /**
       * 样式表。数值与结构对照 dsh-db-tool 的 .dbt-*：
       * panel 16px padding / gap 10px、card 12px padding / 圆角 12px、
       * btn 无边框 + surface 底 + 8px 圆角、表格 hairline 行线 + 毛玻璃 sticky 表头。
       */
      const CSS = [
        '.dbc-root{',
        '--dbc-accent:var(--dsh-accent,#0a84ff);',
        '--dbc-surface:rgba(120,120,128,.12);',
        '--dbc-surface-strong:rgba(120,120,128,.18);',
        '--dbc-separator:rgba(120,120,128,.24);',
        '--dbc-seg-active:rgba(255,255,255,.14);',
        '--dbc-text-secondary:rgba(235,235,245,.72);',
        '--dbc-danger:#ff453a;--dbc-success:#30d158;--dbc-warning:#ffd60a;',
        '--dbc-th-bg:rgba(30,30,32,.72);',
        '--dbc-radius-card:12px;--dbc-radius-ctrl:8px;--dbc-radius-pill:6px;',
        '--dbc-ease:cubic-bezier(.25,.1,.25,1);',
        '--dbc-mono:ui-monospace,"SF Mono",Menlo,Consolas,monospace;',
        // 编辑器光标：textarea 的文字是透明的，caret-color 不能用 currentColor（会跟着一起透明）
        '--dbc-caret:rgba(235,235,245,.92);',
        'font-size:13px;line-height:1.45;display:flex;flex-direction:column;gap:10px;',
        'padding:16px;height:100%;box-sizing:border-box;overflow-y:auto;}',
        // 主题跟随：.dbc-root 上由 JS 打 data-dbc-theme（读宿主实际背景亮度，不是系统主题）
        // color-scheme 会连带把原生控件（select 的下拉、滚动条）切到对应主题。
        '.dbc-root[data-dbc-theme=dark]{color-scheme:dark;}',
        '.dbc-root[data-dbc-theme=light]{color-scheme:light;',
        '--dbc-accent:var(--dsh-accent,#007aff);',
        '--dbc-surface:rgba(120,120,128,.10);',
        '--dbc-surface-strong:rgba(120,120,128,.16);',
        '--dbc-separator:rgba(60,60,67,.16);',
        '--dbc-seg-active:rgba(255,255,255,.92);',
        '--dbc-text-secondary:rgba(60,60,67,.66);',
        '--dbc-danger:#d70015;--dbc-success:#248a3d;--dbc-warning:#b25000;',
        '--dbc-th-bg:rgba(255,255,255,.86);',
        '--dbc-caret:rgba(0,0,0,.85);',
        '}',
        // 页签条对齐 DSH 自己的页签（对话/轨迹/上下文）：
        //   DSH 没有把界面色暴露成 CSS 变量（扫遍 asar 只有 --dsh-boot-* / --dsh-scrollbar-*），
        //   所以这里用 color:inherit + opacity —— 直接继承宿主文字色，深浅主题自动一致。
        // flex:none —— 否则内容高时这一条会被压缩/挤扁（tab 文字和面板标题重叠）
        '.dbc-tabs{flex:none;display:flex;gap:4px;align-items:stretch;height:38px;box-sizing:border-box;',
        'margin:-16px -16px 10px;padding:0 16px;background:transparent;',
        'border-bottom:1px solid var(--dbc-separator);}',
        '.dbc-tabs button{flex:0 0 auto;position:relative;display:flex;align-items:center;',
        'border:none;background:transparent;color:inherit;opacity:.62;padding:0 10px;',
        'font-size:12px;font-weight:500;font-family:inherit;cursor:pointer;white-space:nowrap;',
        'overflow:hidden;text-overflow:ellipsis;transition:opacity .16s var(--dbc-ease);}',
        '.dbc-tabs button:hover{opacity:.9;}',
        '.dbc-tabs button.active{background:transparent;color:inherit;opacity:1;font-weight:600;box-shadow:none;}',
        '.dbc-tabs button.active::after{content:"";position:absolute;left:8px;right:8px;bottom:-1px;height:2px;',
        'border-radius:1px;background:currentColor;}',
        '.dbc-tabs button:focus-visible{outline:2px solid var(--dbc-accent);outline-offset:-2px;}',
        // 页签标题（右侧栏 tab header 里由宿主渲染）：图标与文字必须是一行 flex，
        // 否则 SVG 走 inline 基线对齐，会偏下且和文字黏在一起。
        '.dbc-tab-title{display:inline-flex;align-items:center;gap:6px;line-height:1;min-width:0;}',
        '.dbc-tab-title svg{display:block;flex:0 0 auto;}',
        '.dbc-tab-title>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
        // 卡片 / 行
        // 禁用态统一：鼠标变成"不可用"，并轻微降透明度（否则和可点控件长得一样）
        '.dbc-root button:disabled,.dbc-root select:disabled,.dbc-root input:disabled,.dbc-root textarea:disabled{',
        'cursor:not-allowed;opacity:.55;}',
        // 禁用控件不响应 hover 背景变化（否则看着像能点）
        '.dbc-root button:disabled:hover,.dbc-root select:disabled:hover,.dbc-root input:disabled:hover{',
        'background:var(--dbc-surface);}',
        // 可操作元素统一手型光标（禁用态上面的规则已覆盖）
        '.dbc-root button:not(:disabled),.dbc-root select:not(:disabled),.dbc-root .dbc-browserow:not(.dbc-muted),',
        '.dbc-root .dbc-trow,.dbc-root .dbc-restab{cursor:pointer;}',
        // 占位行（读取中 / 没有匹配 / 未读取到表）不可点：显示禁用光标，不是手型
        '.dbc-root .dbc-browserow.dbc-muted{cursor:not-allowed;}',
        '.dbc-root .dbc-browserow.dbc-muted:hover{background:transparent;}',
        // 没选连接时的表清单 / 表结构：整块不响应鼠标，光标显示禁用
        '.dbc-split.is-disabled,.dbc-browse-bottom.is-disabled{cursor:not-allowed;}',
        '.dbc-split.is-disabled .dbc-col{pointer-events:none;}',
        // 预览区没选表时整块也是禁用态
        '.dbc-browse-bottom.is-disabled *{pointer-events:none;}',
        '.dbc-split.is-disabled .dbc-browserow:hover{background:transparent;}',
        '.dbc-card{background:var(--dbc-surface);border:none;border-radius:var(--dbc-radius-card);padding:12px;display:flex;flex-direction:column;gap:8px;}',
        '.dbc-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;}',
        // 连接表单：两列等宽网格，所有控件同宽（flex 下 select 会按内容收缩，宽度永远对不齐）
        '.dbc-formgrid{display:grid;grid-template-columns:1fr 1fr;gap:8px;align-items:center;}',
        '.dbc-formgrid>*{min-width:0;width:100%;box-sizing:border-box;}',
        '.dbc-muted{color:var(--dbc-text-secondary);}',
        '.dbc-mono{font-family:var(--dbc-mono);font-size:12px;}',
        // 按钮
        '.dbc-btn{border:none;background:var(--dbc-surface);color:inherit;border-radius:var(--dbc-radius-ctrl);',
        'padding:5px 12px;font-size:13px;font-weight:500;font-family:inherit;cursor:pointer;white-space:nowrap;',
        'transition:background .18s var(--dbc-ease),filter .18s var(--dbc-ease),opacity .18s var(--dbc-ease);}',
        '.dbc-btn[disabled]{opacity:.5;cursor:default;}',
        '.dbc-btn.primary{background:var(--dbc-accent);color:#fff;}',
        '.dbc-btn.danger{background:rgba(255,69,58,.15);color:var(--dbc-danger);}',
        '.dbc-btn.sm{padding:3px 8px;font-size:12px;}',
        '.dbc-input.sm{padding:3px 8px;font-size:12px;}',
        // 输入控件
        '.dbc-select,.dbc-input,.dbc-textarea{background:var(--dbc-surface-strong);border:none;color:inherit;',
        'border-radius:var(--dbc-radius-ctrl);padding:5px 10px;font-size:13px;font-family:inherit;}',
        '.dbc-select,.dbc-input{max-width:100%;}',
        // 下拉框不再写死白底：根节点的 color-scheme 管滚动条一类，但**弹层不跟**——
        // Electron/Windows 下原生 option 仍按系统浅色渲染（浅灰底 + 浅色字，看不清）。
        // 所以给 option 显式上色，按 data-dbc-theme 分深浅两套。
        '.dbc-select{-webkit-appearance:auto;appearance:auto;cursor:pointer;color-scheme:inherit;}',
        // 连接选择器：外框是控件外观，里面的 select 透明，右侧嵌权限标签
        '.dbc-pick{position:relative;display:flex;align-items:center;background:var(--dbc-surface-strong);',
        'border-radius:var(--dbc-radius-ctrl);overflow:hidden;}',
        '.dbc-pick-view{display:flex;align-items:center;gap:6px;min-width:0;width:100%;padding:5px 10px;pointer-events:none;}',
        '.dbc-pick-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
        '.dbc-pick-caret{flex:none;opacity:.55;font-size:10px;}',
        '.dbc-pick-native{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer;border:none;',
        'background:transparent;color-scheme:inherit;}',
        '.dbc-field{display:flex;align-items:center;gap:6px;min-width:0;width:100%;}',
        // 全局权限闸：整行用醒目描边框起来，提示这是「一键收紧所有连接」的开关
        '.dbc-globalgate{display:inline-flex;align-items:center;gap:4px;padding:1px 5px;width:fit-content;font-size:11px;',
        'border:1px solid rgba(255,69,58,.45);border-radius:var(--dbc-radius-ctrl);',
        'background:rgba(255,69,58,.05);}',
        '.dbc-globalgate.on{border-color:var(--dbc-danger);background:rgba(255,69,58,.12);}',
        '.dbc-globalgate-label{flex:none;font-size:11px;font-weight:500;color:inherit;white-space:nowrap;}',
        // 闸里的下拉压到 22px：它只是应急开关，不该和表单控件一样大（.dbc-select.sm 本来没有规则）
        '.dbc-globalgate .dbc-select{height:22px;padding:0 5px;font-size:11px;line-height:20px;}',
        // 库种下拉：自绘（原生 option 塞不进 SVG 图标），图标 + 名称 + 箭头
        '.dbc-kinds{position:relative;min-width:0;}',
        '.dbc-kinds-btn{display:flex;align-items:center;gap:8px;width:100%;text-align:left;border:none;}',
        '.dbc-kinds-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
        '.dbc-kinds-backdrop{position:fixed;inset:0;z-index:55;}',
        '.dbc-kinds-menu{position:absolute;z-index:60;top:calc(100% + 4px);left:0;right:0;max-height:280px;overflow:auto;',
        'padding:4px;background:var(--dbc-th-bg);border:1px solid var(--dbc-separator);border-radius:var(--dbc-radius-ctrl);',
        'box-shadow:0 12px 32px rgba(0,0,0,.45);',
        '-webkit-backdrop-filter:blur(20px) saturate(180%);backdrop-filter:blur(20px) saturate(180%);}',
        // 图标统一占 16×16 的槽位，避免各家图形视觉大小不一
        '.dbc-kinds svg{flex:0 0 16px;width:16px;height:16px;}',
        '.dbc-kinds-item{display:flex;align-items:center;gap:8px;width:100%;border:none;background:transparent;color:inherit;',
        'padding:6px 8px;border-radius:6px;cursor:pointer;font-size:13px;font-family:inherit;text-align:left;}',
        '.dbc-kinds-item:hover{background:var(--dbc-surface-strong);}',
        '.dbc-kinds-item.active{color:var(--dbc-accent);font-weight:600;}',
        // 连接表单自带的「基本 / TNS / 自定义」页签（只对支持 DSN 的库种显示）
        '.dbc-formtabs{display:flex;gap:2px;border-bottom:1px solid var(--dbc-separator);}',
        '.dbc-formtabs button{position:relative;border:none;background:transparent;color:inherit;opacity:.62;',
        'padding:5px 10px 7px;font-size:12px;font-family:inherit;cursor:pointer;}',
        '.dbc-formtabs button:hover{opacity:.9;}',
        '.dbc-formtabs button.active{opacity:1;font-weight:600;color:var(--dbc-accent);}',
        '.dbc-formtabs button.active::after{content:"";position:absolute;left:8px;right:8px;bottom:-1px;height:2px;',
        'border-radius:1px;background:currentColor;}',
        '.dbc-card[data-conn-tab=tns] .tab-basic,.dbc-card[data-conn-tab=custom] .tab-basic,',
        '.dbc-card[data-conn-tab=basic] .tab-tns,.dbc-card[data-conn-tab=custom] .tab-tns,',
        '.dbc-card[data-conn-tab=basic] .tab-custom,.dbc-card[data-conn-tab=tns] .tab-custom{display:none;}',
        // 基本页签下没有高级内容，整块藏掉；TNS/自定义 页签里也不再需要「高级」小标题
        '.dbc-card[data-conn-tab=basic] .dbc-adv{display:none;}',
        '.dbc-card[data-conn-tab=tns] .dbc-advtitle,.dbc-card[data-conn-tab=custom] .dbc-advtitle{display:none;}',
        '.dbc-field>.dbc-input,.dbc-field>.dbc-select{flex:1 1 auto;min-width:0;width:auto;}',
        '.dbc-field>*:not(.dbc-flabel){flex:1 1 auto;min-width:0;}',
        // 标签按内容宽度排（不再给固定宽度），控件紧贴标签、吃掉剩余宽度
        '.dbc-flabel{flex:0 0 auto;display:flex;gap:2px;font-size:12px;color:var(--dbc-text-secondary);white-space:nowrap;}',
        '.dbc-fstar{color:#ff453a;}',
        '.dbc-input:disabled{opacity:.6;cursor:not-allowed;background:transparent;border:1px dashed var(--dbc-separator);}',
        '.dbc-select option,.dbc-select optgroup,.dbc-pick-native option,.dbc-pick-native optgroup{',
        'background-color:#1f1f22;color:#ececf0;}',
        '.dbc-root[data-dbc-theme=light] .dbc-select option,',
        '.dbc-root[data-dbc-theme=light] .dbc-select optgroup,',
        '.dbc-root[data-dbc-theme=light] .dbc-pick-native option,',
        '.dbc-root[data-dbc-theme=light] .dbc-pick-native optgroup{background-color:#fff;color:#1c1c1e;}',
        '.dbc-input.sm{padding:4px 8px;font-size:12px;}',
        '.dbc-textarea{font-family:var(--dbc-mono);font-size:12px;line-height:1.5;min-height:120px;resize:vertical;width:100%;box-sizing:border-box;}',
        // 表单高级区（DSN / Instant Client）
        '.dbc-adv{display:flex;flex-direction:column;gap:6px;padding-top:8px;border-top:1px dashed var(--dbc-separator);}',
        // 路径输入：文本框 + 浏览… + 清空（tnsnames.ora / Instant Client 统一这一套）
        '.dbc-pathfield{display:flex;gap:6px;align-items:center;min-width:0;}',
        '.dbc-pathfield .dbc-input{flex:1 1 auto;min-width:0;}',
        '.dbc-pathfield .dbc-pathfield-pick{flex:none;}',
        '.dbc-advtitle{font-size:11px;color:var(--dbc-text-secondary);}',
        '.dbc-adv textarea{font-family:var(--dbc-mono);font-size:12px;line-height:1.4;min-height:52px;resize:vertical;}',
        // 徽标
        '.dbc-badge{border-radius:var(--dbc-radius-pill);padding:1px 6px;font-size:10px;white-space:nowrap;',
        'background:var(--dbc-surface-strong);color:var(--dbc-text-secondary);}',
        '.dbc-badge.ok{background:rgba(48,209,88,.18);color:var(--dbc-success);}',
        '.dbc-badge.fail{background:rgba(255,69,58,.18);color:var(--dbc-danger);}',
        '.dbc-badge.rw{background:rgba(255,214,10,.18);color:var(--dbc-warning);}',
        '.dbc-badge.accent{background:var(--dbc-accent);color:#fff;}',
        // 表格（hairline 行线 + 毛玻璃 sticky 表头）
        // scrollbar-gutter:stable 是必须的：不预留的话，横向滚动条一出现就吃掉一行高度，
        // 触发竖向滚动条，竖向一出现又少一列宽 → 两根滚动条互相触发，拖宽度时就会「闪」。
        '.dbc-tablewrap{border:none;border-radius:var(--dbc-radius-card);overflow:auto;max-height:320px;',
        'background:var(--dbc-surface);scrollbar-gutter:stable;}',
        // 结果表自己滚：**固定上限**，完全不依赖父级高度分配。
        // 试过两条「让它吃掉剩余高度」的路（flex:1 / calc(100% - X)），数据一多都崩：
        // 表格内容会把容器撑大，再被上层裁掉，最后只剩表头可见。这里保持最笨但最稳的做法。
        '.dbc-tablewrap.tall{max-height:52vh;overflow:auto;}',
        // SQL 页：卡片撑满面板；右列竖排，**编辑器吃剩余高度、结果表固定高度贴底**。
        // 这样两块始终占满卡片、底部对齐，拖动条只改结果表高度（编辑器自动让位），
        // 也不用计算「父级还剩多少」——结果表上限用 min(用户拖的值, 剩余空间)。
        '.dbc-card-fill{flex:1 1 auto;min-height:0;overflow:hidden;}',
        // 设置改成齿轮 + 浮层：不再占用主界面高度，也不影响编辑器/结果区的尺寸
        '.dbc-settings-mask{position:fixed;inset:0;z-index:44;}',
        '.dbc-settings-pop{position:fixed;z-index:45;width:380px;max-width:calc(100vw - 24px);max-height:64vh;',
        'overflow-y:auto;overscroll-behavior:contain;padding:10px;display:flex;flex-direction:column;gap:10px;',
        'background:var(--dbc-th-bg);border:1px solid var(--dbc-separator);border-radius:var(--dbc-radius-card);',
        'box-shadow:0 18px 48px rgba(0,0,0,.5);',
        '-webkit-backdrop-filter:blur(20px) saturate(180%);backdrop-filter:blur(20px) saturate(180%);}',
        '.dbc-settings-pop{scrollbar-width:none;}',
        '.dbc-settings-pop::-webkit-scrollbar{width:0;height:0;}',
        '.dbc-floatbar{position:absolute;right:2px;width:8px;border-radius:4px;cursor:grab;',
        'background:rgba(120,120,128,.55);z-index:5;pointer-events:auto;touch-action:none;user-select:none;',
        '}',
        '.dbc-floatbar:hover{background:rgba(120,120,128,.85);}',
        '.dbc-floatbar:active{cursor:grabbing;background:var(--dbc-accent);}',
        // 普通滚动容器：原生滚动条（自绘悬浮条试过，会和拖拽命中互相干扰，已放弃）
        '.dbc-scrollbox{position:relative;overflow:auto;}',
        '.dbc-settings-head{display:flex;align-items:center;gap:8px;font-size:12px;font-weight:600;}',
        '.dbc-settings-head > span{flex:1 1 auto;}',
        '.dbc-settings-x{flex:none;border:none;background:transparent;color:inherit;opacity:.65;cursor:pointer;',
        'font-size:12px;line-height:1;padding:3px 6px;border-radius:4px;}',
        '.dbc-settings-x:hover{opacity:1;background:var(--dbc-surface-strong);}',
        '.dbc-gear{width:28px;height:28px;}',
        '.dbc-gear.active{color:var(--dbc-accent);}',
        // 上行（窗口列表 + 编辑器）按内容定高；剩余高度全给下面的常驻结果区
        '.dbc-card-fill > .dbc-row{flex:0 0 auto;min-height:0;}',
        '.dbc-card-fill .dbc-sqlcol{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;gap:8px;}',
        // 右列里默认都不可伸缩（数据源行 / 消息 / 操作行 / 分页条…）
        '.dbc-card-fill .dbc-sqlcol > *{flex:0 0 auto;}',
        // 编辑器吃剩余、且空间不够时可以压到 160
        '.dbc-card-fill .dbc-sqlcol > .dbc-sqlwrap{flex:0 0 auto;height:220px;min-height:120px;overflow:hidden;}',
        '.dbc-sqlresults{flex:1 1 auto;min-height:120px;display:flex;flex-direction:column;gap:8px;overflow:hidden;}',
        '.dbc-sqlresults > .dbc-tablewrap.tall{flex:1 1 auto;min-height:0;}',
        '.dbc-sqlresults-empty{flex:1 1 auto;display:flex;align-items:center;justify-content:center;font-size:12px;',
        'color:var(--dbc-text-secondary);border:1px dashed var(--dbc-separator);border-radius:var(--dbc-radius-ctrl);}',
        // 结果表：高度=用户拖的值，但**空间不够时允许收缩**（flex-shrink:1）——
        // 这样拖到最大也只会把编辑器压小、不会溢出卡片外框。
                // 表格分两种：
        //   .dbc-table          列结构 / 主键索引浮层 —— 深色，跟面板一致
        //   .dbc-table.zebra    数据结果表 —— 浅色斑马行（PL/SQL 风格）
        // 这样「数据浏览里的列结构」不会被染成浅色，只有真正看数据的地方是浅色。
        '.dbc-table{width:100%;border-collapse:collapse;font-size:12px;}',
        '.dbc-table th,.dbc-table td{border:none;border-bottom:1px solid var(--dbc-separator);padding:7px 10px;',
        'text-align:left;max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
        '.dbc-table th{position:sticky;top:0;z-index:1;background:var(--dbc-th-bg);',
        '-webkit-backdrop-filter:blur(20px) saturate(180%);backdrop-filter:blur(20px) saturate(180%);font-weight:600;}',
        '.dbc-table td{font-family:var(--dbc-mono);}',
        '.dbc-table tbody tr:nth-child(even) td{background:rgba(120,120,128,.09);}',
        '.dbc-table tr:last-child td{border-bottom:none;}',
        // ── 数据结果表：跟主题走（透明底 + 半透明斑马），不再是写死的浅绿/白 ──
        '.dbc-table.zebra{background:transparent;color:inherit;}',
        '.dbc-table.zebra th,.dbc-table.zebra td{border-bottom:1px solid var(--dbc-separator);border-right:1px solid var(--dbc-separator);}',
        '.dbc-table.zebra th{background:var(--dbc-th-bg);color:inherit;border-bottom:1px solid var(--dbc-separator);}',
        // 斑马行用半透明灰：深色主题下是「更亮的条」，浅色主题下是「更暗的条」
        '.dbc-table.zebra tbody tr:nth-child(odd) td{background:transparent;}',
        '.dbc-table.zebra tbody tr:nth-child(even) td{background:rgba(120,120,128,.09);}',
        // null 单元格用主题警示色淡底，深浅主题都能看出是 null
        '.dbc-table.zebra tbody tr:nth-child(odd) td.dbc-cell-null{background:rgba(255,214,10,.06);}',
        '.dbc-table.zebra tbody tr:nth-child(even) td.dbc-cell-null{background:rgba(255,214,10,.12);}',
        '.dbc-table.zebra td.dbc-cell-null{color:var(--dbc-warning);opacity:.85;}',
        // 行号列跟随正文色，只压一点不透明度
        '.dbc-table.zebra .dbc-th-rowno,.dbc-table.zebra .dbc-cell-rowno{color:inherit;opacity:.6;}',
        // 错误框：宽度随内容（fit-content）、整体靠左；「完整报错」在同一行右侧
        '.dbc-errbox{background:rgba(255,69,58,.14);color:var(--dbc-danger);border-radius:var(--dbc-radius-ctrl);',
        'padding:6px 10px;width:fit-content;max-width:100%;font-size:12px;overflow-wrap:break-word;}',
        '.dbc-errsummary{display:flex;align-items:center;gap:14px;cursor:pointer;list-style:none;}',
        '.dbc-errsummary::-webkit-details-marker{display:none;}',
        '.dbc-errtext{flex:1 1 auto;min-width:0;text-align:left;}',
        '.dbc-errtoggle{flex:none;font-size:11px;opacity:.75;text-decoration:underline;white-space:nowrap;}',
        '.dbc-errfull{margin:6px 0 0;white-space:pre-wrap;word-break:break-all;font-size:11px;max-height:240px;overflow:auto;}',
        '.dbc-notice{border-radius:var(--dbc-radius-ctrl);padding:8px 10px;font-size:12px;white-space:pre-wrap;word-break:break-all;',
        'display:flex;gap:8px;align-items:flex-start;}',
        '.dbc-notice-text{flex:1 1 auto;min-width:0;}',
        '.dbc-notice-x{flex:none;border:none;background:transparent;color:inherit;cursor:pointer;opacity:.65;',
        'font-size:12px;line-height:1;padding:2px 4px;border-radius:4px;}',
        '.dbc-notice-x:hover{opacity:1;background:rgba(120,120,128,.2);}',
        '.dbc-notice.info{background:var(--dbc-surface);color:var(--dbc-text-secondary);}',
        '.dbc-notice.ok{background:rgba(48,209,88,.16);color:var(--dbc-success);}',
        '.dbc-notice.error{background:rgba(255,69,58,.14);color:var(--dbc-danger);}',
        '.dbc-notice.warn{background:rgba(255,214,10,.14);color:var(--dbc-warning);}',
        // 浏览页左右分栏
        '.dbc-split{display:flex;gap:10px;align-items:stretch;min-height:0;}',
        // 数据浏览：上区高度可拖（分隔条），下区吃掉剩余空间
        '.dbc-browse-top{flex:none;display:flex;flex-direction:column;gap:8px;overflow:hidden;min-height:0;}',
        '.dbc-browse-top .dbc-split{flex:1 1 auto;min-height:0;}',
        // 上区左右之间的竖分隔条
        '.dbc-vbar{position:relative;z-index:2;flex:none;width:8px;cursor:col-resize;display:flex;',
        'align-items:center;justify-content:center;border-radius:4px;transition:background .12s var(--dbc-ease);}',
        // 命中区向右扩 6px：拖动更好抓；不向左扩 —— 左侧列表的原生滚动条紧贴这里，向左会盖住它
        '.dbc-vbar::before{content:"";position:absolute;top:0;bottom:0;left:0;right:-6px;cursor:col-resize;}',
        // 和横分隔条一致：整条 hover 高亮，中间的短线变主题色
        '.dbc-vbar:hover{background:var(--dbc-surface-strong);}',
        // 两个条用同一种指示杆：3px 粗、44px 长、圆角
        '.dbc-vbar::after{content:"";width:3px;height:44px;border-radius:2px;background:var(--dbc-separator);',
        'transition:background .15s var(--dbc-ease);}',
        '.dbc-vbar:hover::after{background:var(--dbc-accent);}',
        '.dbc-browse-top .dbc-col{min-height:0;}',
        '.dbc-browse-top .dbc-browsetree{max-height:none;flex:1 1 auto;min-height:0;}',
        '.dbc-browse-top .dbc-tablewrap{max-height:none;flex:1 1 auto;min-height:0;}',
        '.dbc-browse-bottom{flex:1 1 auto;min-height:160px;display:flex;flex-direction:column;gap:6px;}',
        // 预览卡：加一道可见边框，明确它是"下方的新卡片"（不是上面卡片的延伸）
        '.dbc-card.dbc-browse-bottom{border:1px solid var(--dbc-separator);}',
        // 长列表：屏幕外的行跳过布局/绘制，滚动和拖动分隔条都更跟手
        '.dbc-browsetree .dbc-browserow{content-visibility:auto;contain-intrinsic-size:auto 34px;}',
        // 占位框统一：不可交互 → 禁用光标
        '.dbc-browse-empty,.dbc-sqlresults-empty{cursor:not-allowed;}',
        '.dbc-card.is-disabled{cursor:not-allowed;}',
        '.dbc-browse-empty{display:flex;align-items:center;justify-content:center;flex:1 1 auto;min-height:120px;',
        'font-size:12px;color:var(--dbc-text-secondary);border:1px dashed var(--dbc-separator);',
        'border-radius:var(--dbc-radius-ctrl);}',
        // 拖动条：整条可拖，hover 时整条高亮（原来只有中间一小段灰杠，太不显眼）
        '.dbc-dragbar{position:relative;z-index:2;flex:none;height:8px;margin:0;cursor:row-resize;display:flex;',
        'align-items:center;justify-content:center;user-select:none;border-radius:4px;',
        'transition:background .12s var(--dbc-ease);}',
        // 上下各多 4px 命中区，条本身不用变粗
        '.dbc-dragbar::before{content:"";position:absolute;left:0;right:0;top:-4px;bottom:-4px;cursor:row-resize;}',
        '.dbc-dragbar:hover{background:var(--dbc-surface-strong);}',
        '.dbc-dragbar::after{content:"";width:64px;height:4px;border-radius:2px;background:rgba(120,120,128,.5);',
        'transition:background .15s var(--dbc-ease);}',
        '.dbc-dragbar:hover::after{background:var(--dbc-accent);}',
        // 筛选 / 排序构造器
        '.dbc-builder{display:flex;flex-direction:column;gap:4px;padding:8px;background:var(--dbc-surface);',
        'border-radius:var(--dbc-radius-ctrl);}',
        '.dbc-filterrow{display:flex;gap:6px;align-items:center;flex-wrap:nowrap;}',
        '.dbc-filterrow.off{opacity:.5;}',
        '.dbc-builder-label{flex:none;font-size:11px;font-weight:600;color:var(--dbc-text-secondary);}',
        '.dbc-filter-on{flex:none;margin:0;}',
        '.dbc-conn{flex:none;font-size:11px;color:var(--dbc-text-secondary);min-width:22px;font-family:var(--dbc-mono);}',
        // 表清单里的对象注释
        '.dbc-objdesc{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;',
        'font-size:10px;color:var(--dbc-text-secondary);text-align:right;font-family:inherit;}',
        // 操作符自定义下拉
        '.dbc-opsel{position:relative;flex:none;}',
        '.dbc-opbtn{width:84px;display:flex;justify-content:space-between;align-items:center;gap:4px;cursor:pointer;}',
        '.dbc-opcaret{font-size:9px;opacity:.6;}',
        '.dbc-colfly{position:absolute;z-index:42;top:calc(100% + 4px);left:0;min-width:150px;max-height:280px;',
        'overflow:auto;padding:4px;background:var(--dbc-th-bg);border:1px solid var(--dbc-separator);',
        'border-radius:var(--dbc-radius-ctrl);box-shadow:0 10px 28px rgba(0,0,0,.4);}',
        '.dbc-colfly .dbc-colmenu-item.active{background:var(--dbc-seg-active);color:var(--dbc-accent);}',
        '.dbc-opsym{flex:none;width:64px;font-family:var(--dbc-mono);}',
        '.dbc-opcn{flex:1 1 auto;text-align:right;font-size:10px;color:var(--dbc-text-secondary);}',
        // AND / OR 可点切换
        '.dbc-conn-btn{border:none;background:none;cursor:pointer;padding:0 4px;border-radius:4px;text-align:center;}',
        '.dbc-conn-btn:hover{background:var(--dbc-surface-strong);color:var(--dbc-accent);}',
        '.dbc-conn-btn.or{color:var(--dbc-warning);font-weight:600;}',
        // 主键 / 索引浮层
        '.dbc-keypanel{position:fixed;z-index:43;left:50%;top:16%;transform:translateX(-50%);width:min(560px,88vw);',
        'max-height:72vh;overflow:auto;padding:10px;background:var(--dbc-th-bg);border:1px solid var(--dbc-separator);',
        'border-radius:var(--dbc-radius-card);box-shadow:0 16px 48px rgba(0,0,0,.5);display:flex;flex-direction:column;gap:8px;',
        '-webkit-backdrop-filter:blur(24px) saturate(180%);backdrop-filter:blur(24px) saturate(180%);}',
        '.dbc-keyrow{display:flex;gap:8px;align-items:center;}',
        '.dbc-col{flex:1 1 0;min-width:0;display:flex;flex-direction:column;gap:8px;}',
        '.dbc-col.tree{flex:0 0 190px;}',
        '.dbc-toolbar{display:flex;gap:3px;align-items:center;flex-wrap:wrap;}',
        '.dbc-toolbar .dbc-iconbtn{font-size:13px;padding:3px 8px;}',
        '.dbc-toolbar .dbc-iconbtn.primary{color:var(--dbc-accent);font-weight:700;}',
        '.dbc-groupedit{display:flex;gap:6px;align-items:center;padding:6px 8px;margin:2px 0;',
        'background:var(--dbc-surface-strong);border:1px solid var(--dbc-accent);border-radius:var(--dbc-radius-ctrl);}',
        '.dbc-groupedit input{flex:1 1 auto;min-width:80px;}',
        '.dbc-confirmbar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:8px 10px;margin:2px 0;',
        'background:rgba(255,69,58,.14);border:1px solid var(--dbc-danger);border-radius:var(--dbc-radius-ctrl);}',
        '.dbc-confirmtext{flex:1 1 200px;display:flex;flex-direction:column;gap:2px;font-size:12px;min-width:0;}',
        '.dbc-confirmtext strong{font-size:12px;}',
        '.dbc-confirmtext span{color:var(--dbc-text-secondary);line-height:1.5;overflow-wrap:anywhere;}',
        '.dbc-confirmactions{display:flex;gap:6px;flex:none;}',
        '.dbc-toolbar .dbc-iconbtn.on{background:var(--dbc-surface-strong);border-radius:var(--dbc-radius-pill);}',
        // 测试连接按钮：转圈 + 结果图标（✓ / ✗），编辑用的铅笔镜像一下（默认朝向反直觉）
        '.dbc-spin{animation:dbc-spin .9s linear infinite;transform-origin:50% 50%;}',
        '@keyframes dbc-spin{to{transform:rotate(360deg)}}',
        '.dbc-flip{display:inline-block;transform:scaleX(-1);}',
        '.dbc-iconbtn.ok{color:var(--dbc-success);}',
        '.dbc-iconbtn.fail{color:var(--dbc-danger);}',
        // 连接目录：经典树控件（PL/SQL Developer 观感：树线 + 三角 + 图标 + 紧凑行高）
        '.dbc-tree{position:relative;padding:4px 0;user-select:none;background:transparent;border-radius:0;overflow:visible;}',
        // 一个节点 = 一行 + 子节点块；竖线画在行上，最后一行不画竖线（经典树的关键）
        '.dbc-tnode{display:flex;flex-direction:column;}',
        '.dbc-tkids{display:flex;flex-direction:column;margin-left:9px;padding-left:11px;border-left:1px solid var(--dbc-separator);}',
        '.dbc-trow{display:flex;align-items:center;height:22px;padding:0 4px;font-size:13px;line-height:22px;',
        'cursor:default;white-space:nowrap;border-radius:3px;position:relative;min-width:0;}',
        '.dbc-trow:hover{background:var(--dbc-surface-strong);}',
        '.dbc-trow.active{background:var(--dbc-surface-strong);}',
        '.dbc-trow.active .dbc-tlabel{color:var(--dbc-accent);font-weight:600;}',
        '.dbc-trow.dragging{opacity:.45;}',
        '.dbc-tgroup > .dbc-tlabel{font-weight:600;}',
        // 插入线：落点画在该行的上/下沿
        '.dbc-trow.drop-before{position:relative;}',
        '.dbc-trow.drop-before::before{content:\'\';position:absolute;left:2px;right:2px;top:-1px;height:2px;',
        'background:var(--dbc-accent);border-radius:1px;box-shadow:0 0 0 1px var(--dbc-accent);}',
        '.dbc-trow.drop-after{position:relative;}',
        '.dbc-trow.drop-after::after{content:\'\';position:absolute;left:2px;right:2px;bottom:-1px;height:2px;',
        'background:var(--dbc-accent);border-radius:1px;box-shadow:0 0 0 1px var(--dbc-accent);}',
        // 放进分组：整行虚线高亮
        '.dbc-trow.drop-into{outline:1px dashed var(--dbc-accent);outline-offset:-3px;background:var(--dbc-surface-strong);}',
        '.dbc-troot > .dbc-tlabel{font-weight:600;}',
        '.dbc-tarrow{flex:none;width:12px;height:14px;display:flex;align-items:center;justify-content:center;',
        'border:none;background:transparent;color:var(--dbc-text-secondary);padding:0;cursor:pointer;transition:transform .12s var(--dbc-ease);}',
        '.dbc-tarrow.open{transform:rotate(90deg);}',
        '.dbc-tarrow.leaf{visibility:hidden;}',
        '.dbc-ticon{flex:none;width:15px;display:flex;align-items:center;justify-content:center;margin-right:1px;}',
        '.dbc-ticon.folder{color:#e0a93b;}',
        '.dbc-ticon.broken{color:var(--dbc-warning);}',
        '.dbc-tbadge{flex:none;font-size:10px;white-space:nowrap;padding:1px 6px;border-radius:var(--dbc-radius-pill);',
        'background:rgba(255,214,10,.16);color:var(--dbc-warning);}',
        '.dbc-ticon.conn{color:#4f9fe0;}',
        '.dbc-ticon.http{color:#b07fd8;}',
        '.dbc-tlabel{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;}',
        '.dbc-tspacer{flex:1 1 auto;min-width:6px;}',
        // 连接行上的权限标签：只读展示，改权限走编辑表单
        '.dbc-tmode{flex:none;font-family:var(--dbc-mono);font-size:10px;line-height:15px;padding:0 6px;border:none;',
        'border-radius:var(--dbc-radius-pill);background:var(--dbc-surface-strong);color:var(--dbc-text-secondary);cursor:default;}',
        // 可点的权限模式标签（点一下循环切换）
        '.dbc-badge-btn{cursor:pointer;border:none;font-family:inherit;font-size:inherit;}',
        '.dbc-badge-btn:hover{filter:brightness(1.25);}',
        '.dbc-tmode.confirm{background:rgba(10,132,255,.18);color:var(--dbc-accent);font-weight:600;}',
        '.dbc-tmode.rw{background:rgba(255,159,10,.2);color:var(--dbc-warning);font-weight:600;}',
        // 数据预览：NULL 与空串区分、行号、列头可排序（表格改成浅色底，文字色也要换）
        '.dbc-cell-null{color:#8a8a8e;opacity:.75;font-family:var(--dbc-mono);font-size:10px;}',
        '.dbc-th-rowno{width:30px;text-align:right;color:#6b6b70;opacity:.85;font-weight:400;}',
        '.dbc-cell-rowno{width:30px;text-align:right;font-family:var(--dbc-mono);font-size:10px;',
        'color:var(--dbc-text-secondary);opacity:.6;}',
        '.dbc-th-drag{position:relative;cursor:grab;}',
        '.dbc-th-drag:active{cursor:grabbing;}',
        // 拖动中的列淡出；目标列左右半边决定插前面还是后面，画一条竖线
        '.dbc-th-drag.dragging{opacity:.45;}',
        '.dbc-th-drag.drop-before::after,.dbc-th-drag.drop-after::after{content:"";position:absolute;top:0;bottom:0;',
        'width:2px;background:var(--dbc-accent);z-index:2;}',
        '.dbc-th-drag.drop-before::after{left:0;}',
        '.dbc-th-drag.drop-after::after{right:0;}',
        // 列头右键菜单：勾选显示/隐藏列
        '.dbc-colmenu-mask{position:fixed;inset:0;z-index:40;}',
        '.dbc-colmenu{position:fixed;z-index:41;min-width:270px;max-width:340px;max-height:340px;overflow:auto;padding:6px;',
        'background:var(--dbc-th-bg);border:1px solid var(--dbc-separator);border-radius:var(--dbc-radius-ctrl);',
        'box-shadow:0 10px 28px rgba(0,0,0,.4);-webkit-backdrop-filter:blur(20px) saturate(180%);',
        'backdrop-filter:blur(20px) saturate(180%);}',
        '.dbc-colmenu-title{display:flex;align-items:center;gap:8px;font-size:11px;color:var(--dbc-text-secondary);padding:4px 6px 6px;}',
        '.dbc-colmenu-title > span{flex:1 1 auto;min-width:0;}',
        '.dbc-colmenu-reset{flex:none;display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;',
        'border:none;background:var(--dbc-surface);color:inherit;border-radius:8px;cursor:pointer;opacity:.85;}',
        '.dbc-colmenu-reset:hover{opacity:1;background:var(--dbc-surface-strong);}',
        '.dbc-colmenu-item{position:relative;display:flex;gap:6px;align-items:center;padding:3px 6px;font-size:12px;cursor:pointer;',
        'font-family:var(--dbc-mono);border-radius:4px;}',
        // 菜单项也能拖排序，同样有指示线（这次是横线）
        '.dbc-colmenu-item.dragging{opacity:.45;}',
        '.dbc-colmenu-item.drop-before::after,.dbc-colmenu-item.drop-after::after{content:"";position:absolute;left:4px;right:4px;',
        'height:2px;background:var(--dbc-accent);}',
        '.dbc-colmenu-item.drop-before::after{top:-1px;}',
        '.dbc-colmenu-item.drop-after::after{bottom:-1px;}',
        '.dbc-colmenu-item:hover{background:var(--dbc-surface-strong);}',
        '.dbc-colmenu-item input{flex:none;margin:0;}',
        '.dbc-colmenu-actions{margin-top:6px;padding-top:6px;border-top:1px solid var(--dbc-separator);',
        'display:flex;gap:6px;flex-wrap:wrap;}',
        // 菜单里的字段描述
        '.dbc-colmenu-desc{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;',
        'font-size:10px;color:var(--dbc-text-secondary);text-align:right;font-family:inherit;}',
        '.dbc-tcount{flex:none;font-family:var(--dbc-mono);font-size:10px;color:var(--dbc-text-secondary);opacity:.75;margin-left:4px;}',
        '.dbc-tacts{flex:none;display:flex;gap:1px;opacity:0;transition:opacity .12s var(--dbc-ease);}',
        '.dbc-trow:hover .dbc-tacts{opacity:1;}',
        // 选中的行常驻显示右侧按钮：否则「选中」除了变色没有任何作用
        '.dbc-trow.active .dbc-tacts{opacity:1;}',
        '.dbc-iconbtn{border:none;background:transparent;color:inherit;cursor:pointer;border-radius:var(--dbc-radius-pill);',
        'padding:1px 5px;font-size:12px;line-height:1.35;font-family:inherit;}',
        '.dbc-iconbtn:hover{background:var(--dbc-surface-strong);}',
        '.dbc-iconbtn.danger{color:var(--dbc-danger);}',
        '.dbc-iconbtn[disabled]{opacity:.4;cursor:default;}',
        '.dbc-tempty{height:21px;line-height:21px;padding:0 4px 0 2px;font-size:11px;color:var(--dbc-text-secondary);opacity:.8;}',
        '.dbc-browsetree{max-height:300px;overflow:auto;background:var(--dbc-surface);border-radius:var(--dbc-radius-card);}',
        '.dbc-browserow{display:flex;gap:6px;align-items:center;padding:7px 10px;font-size:12px;font-family:var(--dbc-mono);',
        'cursor:pointer;border-bottom:1px solid var(--dbc-separator);transition:background .15s var(--dbc-ease);',
        'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
        '.dbc-browserow:last-child{border-bottom:none;}',
        '.dbc-browserow.active{color:var(--dbc-accent);font-weight:600;}',
        // 表清单里的对象名 + 视图标记
        '.dbc-objname{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
        '.dbc-objkind{flex:none;font-size:9px;line-height:14px;padding:0 4px;border-radius:3px;',
        'background:var(--dbc-surface-strong);color:var(--dbc-text-secondary);font-family:inherit;}',
        // hover 仅在精确指针设备生效（触屏不粘）
        '@media (hover:hover) and (pointer:fine){',
        '.dbc-btn:hover{background:var(--dbc-surface-strong);}',
        '.dbc-btn.primary:hover{filter:brightness(1.1);}',
        '.dbc-btn.danger:hover{background:rgba(255,69,58,.24);}',
        '.dbc-browserow:hover{background:var(--dbc-surface-strong);}',
        // hover：只有浅色结果表用浅蓝，深色的列结构表沿用原来的叠加色
        '.dbc-table tbody tr:hover td{background:var(--dbc-surface-strong);}',
        // 列宽拖拽把手：贴在列头右边缘，hover 变色
        '.dbc-th-drag{position:relative;}',
        // th 上有 overflow:hidden（表头省略号），把手必须落在 padding 盒内才不会被裁掉
        '.dbc-colresize{position:absolute;top:0;right:0;width:7px;height:100%;cursor:col-resize;z-index:2;}',
        '.dbc-colresize::after{content:"";position:absolute;top:15%;bottom:15%;right:3px;width:1px;',
        'background:transparent;transition:background .12s var(--dbc-ease);}',
        '.dbc-colresize:hover::after,.dbc-colresize:active::after{background:var(--dbc-accent);}',
        // 单元格右键菜单（样式对齐列菜单，但更窄）
        '.dbc-cellmenu{position:fixed;z-index:41;min-width:168px;padding:4px;background:var(--dbc-th-bg);',
        'border:1px solid var(--dbc-separator);border-radius:10px;box-shadow:0 12px 32px rgba(0,0,0,.45);',
        '-webkit-backdrop-filter:blur(20px) saturate(180%);backdrop-filter:blur(20px) saturate(180%);}',
        '.dbc-cellmenu-title{font-size:11px;color:var(--dbc-text-secondary);padding:4px 6px 6px;',
        'max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
        '.dbc-cellmenu-item{display:flex;align-items:center;width:100%;border:none;background:transparent;',
        'color:inherit;padding:6px 8px;border-radius:6px;font-size:12px;font-family:inherit;',
        'cursor:pointer;text-align:left;}',
        '.dbc-cellmenu-item:hover{background:var(--dbc-surface-strong);}',
        '.dbc-cellmenu-toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:60;',
        'padding:7px 14px;border-radius:999px;font-size:12px;background:rgba(30,30,32,.92);color:#f5f5f7;',
        'box-shadow:0 8px 24px rgba(0,0,0,.35);pointer-events:none;}',
        '.dbc-table.zebra tbody tr:hover td{background:rgba(10,132,255,.16);}',
        '.dbc-table.zebra tbody tr:hover td.dbc-cell-null{background:rgba(10,132,255,.24);}',
        '}', // 关闭 @media (hover/pointer)——漏了这个，后面所有规则都被并进这个块
        // SQL 编辑器：白底 + 高亮镜像层（textarea 文字透明，颜色由镜像层出）；行号已去掉
        '.dbc-sqlwrap{display:flex;align-items:stretch;border:1px solid var(--dbc-separator);',
        'border-radius:var(--dbc-radius-ctrl);overflow:hidden;background:var(--dbc-surface);}',
        '.dbc-edwrap{position:relative;flex:1 1 auto;min-width:0;height:100%;}',
        '.dbc-hl{margin:0;position:absolute;inset:0;padding:8px 10px;overflow:auto;pointer-events:none;',
        'font-family:var(--dbc-mono);font-size:13.5px;line-height:1.5;white-space:pre-wrap;word-wrap:break-word;',
        'background:transparent;color:inherit;box-sizing:border-box;',
        // 镜像层不能出滚动条：滚动条会吃掉宽度，导致它和 textarea 的换行点不一致
        'scrollbar-width:none;}',
        '.dbc-hl::-webkit-scrollbar{width:0;height:0;}',
        // box-sizing:border-box —— 原来 content-box 下 textarea 内容宽 = 容器宽，而镜像层还要减掉左右 padding，
        // 两边换行点差 20px，长行折行时光标和文字就会错位（用户说的「光标乱飞」）。
        '.dbc-sqlarea{position:relative;width:100%;height:100%;padding:8px 10px;border:none;',
        'box-sizing:border-box;outline:none;resize:none;background:transparent;color:transparent;',
        'caret-color:var(--dbc-caret);scrollbar-width:none;',
        'font-family:var(--dbc-mono);font-size:13.5px;line-height:1.5;white-space:pre-wrap;word-wrap:break-word;}',
        // 原生滚动条出现/消失会改变内容宽度 → 换行点跟着变 → 视觉上光标跳行；直接藏掉，滚动仍可用
        '.dbc-sqlarea::-webkit-scrollbar{width:0;height:0;}',
        '.dbc-sqlarea::selection{background:rgba(10,91,211,.22);}',
        '.dbc-sqlarea::placeholder{color:var(--dbc-text-secondary);}',
        // 报错定位：红波浪线（PL/SQL Developer 那个效果）
        '.dbc-sql-error{text-decoration:underline wavy var(--dbc-danger);text-decoration-skip-ink:none;',
        'text-underline-offset:2px;}',
        // 多语句结果标签：一条语句一个，点着切换
        '.dbc-restabs{display:flex;gap:4px;flex-wrap:wrap;}',
        '.dbc-restab{border:none;background:var(--dbc-surface);color:inherit;border-radius:var(--dbc-radius-pill);',
        'padding:2px 8px;font-size:11px;font-family:var(--dbc-mono);cursor:pointer;opacity:.72;',
        'white-space:nowrap;transition:opacity .15s var(--dbc-ease);}',
        '.dbc-restab:hover{opacity:1;}',
        '.dbc-restab.active{background:var(--dbc-accent);color:#fff;opacity:1;}',
        // 高亮配色表
        '.dbc-hlgrid{display:grid;grid-template-columns:auto auto auto auto 1fr 1fr;gap:4px 8px;align-items:center;',
        'font-size:11px;}',
        '.dbc-hlgrid input[type="color"]{width:38px;height:20px;padding:0;border:1px solid var(--dbc-separator);',
        'border-radius:4px;background:none;cursor:pointer;}',
        '.dbc-suggest{position:fixed;z-index:45;min-width:150px;max-height:220px;overflow:auto;padding:4px;',
        'background:var(--dbc-th-bg);border:1px solid var(--dbc-separator);border-radius:var(--dbc-radius-ctrl);',
        'box-shadow:0 10px 28px rgba(0,0,0,.4);-webkit-backdrop-filter:blur(20px) saturate(180%);',
        'backdrop-filter:blur(20px) saturate(180%);}',
        '.dbc-suggest-item{padding:3px 8px;font-family:var(--dbc-mono);font-size:13px;cursor:pointer;border-radius:4px;',
        'white-space:nowrap;}',
        // 选中项用实心强调色 + 白字：原来是「淡灰底 + 蓝字」，在白色浮层上几乎看不出选中的是哪个
        '.dbc-suggest-item.active{background:var(--dbc-accent);color:#fff;}',
        '.dbc-suggest-item:hover{background:var(--dbc-surface-strong);}',
        '.dbc-suggest-item.active:hover{background:var(--dbc-accent);color:#fff;}',
        '.dbc-replacebox{min-height:120px;font-family:var(--dbc-mono);font-size:12px;}',
        // 数据源地址：读表清单的状态用颜色表达（读取中 / 已完成 / 失败）
        '.dbc-conn-addr{transition:color .15s;}',
        '.dbc-conn-addr.is-loading{color:var(--dbc-warning);}',
        '.dbc-conn-addr.is-ok{color:var(--dbc-success, #30a46c);}',
        '.dbc-conn-addr.is-error{color:var(--dbc-danger, #e5484d);font-weight:600;}',
        // SQL 多窗口：左侧栏 = 可滚动的窗口列表 + 固定在底部的「+ 新建」
        // 外层 overflow:hidden，只有 list 滚动 —— 这样新建按钮不会跟着窗口列表一起滑
        '.dbc-sqldocs{flex:0 0 200px;display:flex;flex-direction:column;gap:4px;overflow:hidden;',
        'border:1px solid var(--dbc-separator);border-radius:var(--dbc-radius-ctrl);padding:6px;background:var(--dbc-surface);}',
        '.dbc-sqldocs-list{flex:1 1 auto;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:3px;}',
        '.dbc-sqldocs-add{flex:none;margin-bottom:2px;}',
        '.dbc-sqldoc{flex:none;display:flex;flex-direction:column;gap:1px;padding:4px 7px;border-radius:4px;cursor:pointer;',
        'font-size:12px;overflow:hidden;}',
        '.dbc-sqldoc:hover{background:var(--dbc-surface-strong);}',
        '.dbc-sqldoc.active{background:var(--dbc-accent);color:#fff;}',
        '.dbc-sqldoc-top{display:flex;align-items:center;gap:4px;}',
        '.dbc-sqldoc-name{flex:1 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
        '.dbc-sqldoc-conn{font-size:10px;opacity:.7;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
        '.dbc-sqldoc-x{flex:none;border:none;background:transparent;color:inherit;cursor:pointer;font-size:12px;',
        'line-height:1;padding:0 2px;opacity:.65;}',
        '.dbc-sqldoc-x:hover{opacity:1;}',
      ].join('')

      const cellText = (value) => {
        if (value === null || value === undefined) return ''
        return typeof value === 'string' ? value : JSON.stringify(value)
      }

      /** 单元格最多渲染这么多字符（CLOB 之类只渲染开头，完整内容留在 title 里）。 */
      const CELL_MAX_CHARS = 300

      /** 数据预览每页行数的可选值。 */
      const ROW_LIMITS = [50, 100, 500, 1000]

      /**
       * 列类型带上长度/精度：VARCHAR2(60)、NUMBER(10,2)、RAW(16)。
       * DATA_TYPE 本身只有类型名，长度要自己拼（CHAR 用 CHAR_LENGTH，RAW 用 DATA_LENGTH）。
       * 别名必须是 DATA_TYPE，前端那一列不用改。
       */
      const COLUMN_TYPE_EXPR =
        'CASE' +
        " WHEN c.DATA_TYPE IN ('VARCHAR2','NVARCHAR2','CHAR','NCHAR') THEN c.DATA_TYPE || '(' || c.CHAR_LENGTH || ')'" +
        " WHEN c.DATA_TYPE = 'RAW' THEN c.DATA_TYPE || '(' || c.DATA_LENGTH || ')'" +
        " WHEN c.DATA_TYPE = 'NUMBER' AND c.DATA_PRECISION IS NOT NULL AND c.DATA_SCALE IS NOT NULL THEN c.DATA_TYPE || '(' || c.DATA_PRECISION || ',' || c.DATA_SCALE || ')'" +
        " WHEN c.DATA_TYPE = 'NUMBER' AND c.DATA_PRECISION IS NOT NULL THEN c.DATA_TYPE || '(' || c.DATA_PRECISION || ')'" +
        ' ELSE c.DATA_TYPE END'

      /**
       * 数据预览的筛选 / 排序构造器（Navicat 那种）。
       * 操作符取 Oracle 通用集合；值按列类型决定要不要加单引号。
       */
      const FILTER_OPERATORS = [
        ['=', '等于'],
        ['<>', '不等于'],
        ['>', '大于'],
        ['>=', '大于等于'],
        ['<', '小于'],
        ['<=', '小于等于'],
        ['LIKE', '包含'],
        ['NOT LIKE', '不包含'],
        ['IN', '在列表中'],
        ['NOT IN', '不在列表中'],
        ['IS NULL', '为空'],
        ['IS NOT NULL', '不为空'],
      ]

      /** 这些操作符的值要按逗号拆成列表。 */
      const LIST_OPERATORS = ['IN', 'NOT IN']

      /** 这些操作符不吃值（选了就把值输入框置灰）。 */
      const NO_VALUE_OPERATORS = ['IS NULL', 'IS NOT NULL']

      /** 单个字面量：数值列且看着像数字就不加引号。 */
      const toLiteral = (raw, type) => {
        const text = String(raw).trim()
        if (isNumericColumn(type) && /^-?\d+(\.\d+)?$/.test(text)) return text
        return "'" + text.replace(/'/g, "''") + "'"
      }

      /** 是不是数值列 —— 决定值要不要加单引号。 */
      const isNumericColumn = (dataType) =>
        /^(NUMBER|FLOAT|BINARY_FLOAT|BINARY_DOUBLE|INTEGER|DECIMAL|NUMERIC)/i.test(String(dataType ?? ''))

      /** 单条筛选条件 → SQL 片段；条件没填完就返回空串（忽略）。 */
      const filterToSql = (filter, columns, quoteCol) => {
        const name = String(filter?.col ?? '')
        if (name === '') return ''
        const type = (columns ?? []).find((row) => String(row[0]) === name)?.[1]
        // 列名引用交给调用方的方言：Oracle/达梦的字典名是大写（显示名被转成了小写），
        // 不能用「显示名 + 双引号」——那样会按小写去找列，报无效的列名。
        const col = typeof quoteCol === 'function' ? quoteCol(name) : '"' + name.replace(/"/g, '""') + '"'
        const op = String(filter?.op ?? '=')
        if (op === 'IS NULL' || op === 'IS NOT NULL') return col + ' ' + op
        const raw = String(filter?.value ?? '').trim()
        if (raw === '') return ''
        // IN / NOT IN：值按逗号拆，逐个决定要不要引号
        if (LIST_OPERATORS.includes(op)) {
          const items = raw
            .split(',')
            .map((x) => x.trim())
            .filter((x) => x !== '')
          if (items.length === 0) return ''
          return col + ' ' + op + ' (' + items.map((x) => toLiteral(x, type)).join(', ') + ')'
        }
        if (op === 'LIKE' || op === 'NOT LIKE') return col + ' ' + op + " '%" + raw.replace(/'/g, "''") + "%'"
        return col + ' ' + op + ' ' + toLiteral(raw, type)
      }

      /**
       * 全部筛选条件按顺序拼起来（未勾选的条件跳过；一条都没有就返回空串）。
       * 每条条件自带连接词（存在这一条上，表示「它怎么接到前一条」）。
       * 直接按顺序拼，不额外加括号 —— 混合 AND / OR 时请自己留意 Oracle 的优先级
       * （AND 高于 OR），要精确分组就去 SQL 控制台手写。
       */
      const buildWhere = (filters, columns, quoteCol) => {
        const parts = []
        for (const f of filters ?? []) {
          if (f.on === false) continue
          const part = filterToSql(f, columns, quoteCol)
          if (part === '') continue
          if (parts.length === 0) {
            parts.push(part)
          } else {
            parts.push((String(f.join ?? 'and').toLowerCase() === 'or' ? 'OR ' : 'AND ') + part)
          }
        }
        return parts.join(' ')
      }

      /** 多列排序 → ORDER BY 片段。 */
      const buildOrderBy = (orders, quoteCol) =>
        (orders ?? [])
          .filter((o) => o && o.col)
          .map((o) => {
            const col = typeof quoteCol === 'function' ? quoteCol(o.col) : '"' + String(o.col).replace(/"/g, '""') + '"'
            return col + ' ' + (o.dir === 'desc' ? 'DESC' : 'ASC')
          })
          .join(', ')

      /** Oracle 自带的系统 schema：ALL_TABLES 里一大堆，混在业务库里没法用，直接排除。 */
      const SYS_SCHEMAS = [
        'SYS',
        'SYSTEM',
        'APPQOSSYS',
        'AUDSYS',
        'CTXSYS',
        'DBSFWUSER',
        'DBSNMP',
        'DVSYS',
        'GSMADMIN_INTERNAL',
        'GSMCATUSER',
        'GSMUSER',
        'LBACSYS',
        'MDSYS',
        'OJVMSYS',
        'OLAPSYS',
        'ORDDATA',
        'ORDSYS',
        'OUTLN',
        'REMOTE_SCHEDULER_AGENT',
        'SI_INFORMTN_SCHEMA',
        'SYS$UMF',
        'SYSBACKUP',
        'SYSDG',
        'SYSKM',
        'SYSRAC',
        'WMSYS',
        'XDB',
        'ANONYMOUS',
        'DIP',
        'GGSYS',
        'XS$NULL',
        'RDSADMIN',
      ]

      /** SQL 关键字（智能提示 + 美化时统一大写）。长的排前面，避免 UNION 抢了 UNION ALL。 */
      const SQL_KEYWORDS = [
        'UNION ALL',
        'GROUP BY',
        'ORDER BY',
        'CONNECT BY',
        'START WITH',
        'LEFT OUTER JOIN',
        'RIGHT OUTER JOIN',
        'FULL OUTER JOIN',
        'LEFT JOIN',
        'RIGHT JOIN',
        'INNER JOIN',
        'FULL JOIN',
        'CROSS JOIN',
        'INSERT INTO',
        'DELETE FROM',
        'CREATE TABLE',
        'CREATE VIEW',
        'ALTER TABLE',
        'DROP TABLE',
        'UNION',
        'INTERSECT',
        'MINUS',
        'SELECT',
        'FROM',
        'WHERE',
        'HAVING',
        'JOIN',
        'ON',
        'AS',
        'AND',
        'OR',
        'NOT',
        'NULL',
        'IS',
        'IN',
        'LIKE',
        'BETWEEN',
        'EXISTS',
        'ANY',
        'SOME',
        'ALL',
        'DISTINCT',
        'CASE',
        'WHEN',
        'THEN',
        'ELSE',
        'END',
        'INSERT',
        'VALUES',
        'UPDATE',
        'SET',
        'DELETE',
        'MERGE',
        'USING',
        'MATCHED',
        'CREATE',
        'ALTER',
        'DROP',
        'TRUNCATE',
        'TABLE',
        'VIEW',
        'INDEX',
        'SEQUENCE',
        'SYNONYM',
        'TRIGGER',
        'PROCEDURE',
        'FUNCTION',
        'PACKAGE',
        'GRANT',
        'REVOKE',
        'COMMIT',
        'ROLLBACK',
        'SAVEPOINT',
        'BEGIN',
        'DECLARE',
        'EXCEPTION',
        'LOOP',
        'WHILE',
        'FOR',
        'IF',
        'ELSIF',
        'CURSOR',
        'OPEN',
        'CLOSE',
        'FETCH',
        'INTO',
        'RETURN',
        'ASC',
        'DESC',
        'NULLS',
        'FIRST',
        'LAST',
        'ROWNUM',
        'ROWID',
        'LEVEL',
        'PRIOR',
        'WITH',
        'OFFSET',
        'ROWS',
        'ONLY',
        'NEXT',
        'DUAL',
        'SYSDATE',
        'SYSTIMESTAMP',
      ]

      /** 常用函数（智能提示用）。 */
      /**
       * 各方言的常用关键字（在通用 SQL_KEYWORDS 之上追加）。
       * 只放「这个库特有、且写 SQL 时高频」的词，避免把候选池撑得太大。
       */
      /** PostgreSQL 关键字：驱动 id 可能是 postgres，也可能是 postgresql，共用同一份。 */
      const PG_KEYWORDS = [
        'LIMIT', 'OFFSET', 'ILIKE', 'RETURNING', 'SERIAL', 'BIGSERIAL',
        'ON CONFLICT', 'DO UPDATE', 'DISTINCT ON', 'LATERAL', 'WITH RECURSIVE',
        'NOW()', 'COALESCE', 'NULLIF', 'GENERATE_SERIES', 'SHOW TABLES',
      ]

      const DIALECT_KEYWORDS = {
        oracle: [
          'ROWNUM', 'ROWID', 'LEVEL', 'SYSDATE', 'SYSTIMESTAMP', 'DUAL',
          'NVL', 'NVL2', 'DECODE', 'TO_CHAR', 'TO_DATE', 'TO_NUMBER',
          'LISTAGG', 'CONNECT BY', 'START WITH', 'MERGE INTO', 'MINUS',
          'SYS_CONNECT_BY_PATH', 'CONNECT_BY_ROOT', 'PRIOR',
          'FETCH FIRST', 'OFFSET', 'PIVOT', 'UNPIVOT', 'AUTHID',
        ],
        dm: [
          'ROWNUM', 'ROWID', 'LEVEL', 'SYSDATE', 'SYSTIMESTAMP', 'DUAL',
          'NVL', 'DECODE', 'TO_CHAR', 'TO_DATE', 'CONNECT BY', 'START WITH',
          'SYS_CONNECT_BY_PATH', 'CONNECT_BY_ROOT', 'PRIOR',
          'MERGE INTO', 'MINUS', 'LIMIT', 'OFFSET', 'TOP',
        ],
        mysql: [
          'LIMIT', 'OFFSET', 'AUTO_INCREMENT', 'UNSIGNED', 'ENGINE', 'CHARSET',
          'NOW()', 'CURDATE()', 'IFNULL', 'DATE_FORMAT', 'GROUP_CONCAT',
          'ON DUPLICATE KEY UPDATE', 'REPLACE INTO', 'SHOW TABLES', 'DESCRIBE',
        ],
        mariadb: [
          'LIMIT', 'OFFSET', 'AUTO_INCREMENT', 'UNSIGNED', 'ENGINE', 'CHARSET',
          'NOW()', 'CURDATE()', 'IFNULL', 'DATE_FORMAT', 'GROUP_CONCAT',
          'ON DUPLICATE KEY UPDATE', 'REPLACE INTO', 'SHOW TABLES', 'DESCRIBE',
        ],
        postgres: PG_KEYWORDS,
        postgresql: PG_KEYWORDS,
      }

      const SQL_FUNCTIONS = [
        'COUNT',
        'SUM',
        'AVG',
        'MIN',
        'MAX',
        'NVL',
        'NVL2',
        'COALESCE',
        'NULLIF',
        'DECODE',
        'TO_CHAR',
        'TO_DATE',
        'TO_NUMBER',
        'TRUNC',
        'ROUND',
        'CEIL',
        'FLOOR',
        'MOD',
        'ABS',
        'POWER',
        'SQRT',
        'SUBSTR',
        'INSTR',
        'LENGTH',
        'TRIM',
        'LTRIM',
        'RTRIM',
        'UPPER',
        'LOWER',
        'INITCAP',
        'REPLACE',
        'LPAD',
        'RPAD',
        'CONCAT',
        'REGEXP_LIKE',
        'REGEXP_REPLACE',
        'REGEXP_SUBSTR',
        'LISTAGG',
        'ROW_NUMBER',
        'RANK',
        'DENSE_RANK',
        'LAG',
        'LEAD',
        'FIRST_VALUE',
        'LAST_VALUE',
        'PARTITION',
        'OVER',
        'CAST',
        'EXTRACT',
        'ADD_MONTHS',
        'MONTHS_BETWEEN',
        'LAST_DAY',
        'NEXT_DAY',
        'CURRENT_DATE',
      ]

      /** 美化的换行点（长的排前面，先匹配先换行）。 */
      const SQL_BREAKS = [
        'UNION ALL',
        'GROUP BY',
        'ORDER BY',
        'CONNECT BY',
        'START WITH',
        'LEFT OUTER JOIN',
        'RIGHT OUTER JOIN',
        'FULL OUTER JOIN',
        'LEFT JOIN',
        'RIGHT JOIN',
        'INNER JOIN',
        'FULL JOIN',
        'CROSS JOIN',
        'SELECT',
        'FROM',
        'WHERE',
        'HAVING',
        'UNION',
        'INTERSECT',
        'MINUS',
        'INSERT INTO',
        'VALUES',
        'UPDATE',
        'DELETE FROM',
        'JOIN',
        'ON',
        'AND',
        'OR',
      ]

      const escapeRe = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

      /**
       * 美化规则：按 PL/SQL Developer 的默认值内置（原来支持读 .br 文件，已去掉）。
       *   - OnOneLineIfPossible = TRUE：能塞进 RightMargin 就不拆行
       *     （`SELECT * FROM hcm_item hi` 这种短语句美化后仍然是一行）；
       *   - RightMargin = 100：超过才按子句拆。
       *
       * PL/SQL 的 .br 里还有 IdentifierCase 一项，**故意不实现**：Oracle 的标识符大小写敏感，
       * 美化时顺手把标识符改大小写可能让 SQL 直接报「表不存在」。关键字大写是安全的
       * （Oracle 不区分关键字大小写），标识符不是 —— 所以标识符一律原样不动。
       */
      const DEFAULT_FORMAT_RULES = {
        br: {},
        indent: 2,
        keywordCase: 1,
        commaAfter: true,
        emptyLines: 1,
        oneLineIfPossible: true,
        whereSplitAndOr: true,
        andOrAfterExpression: false,
        andOrUnderWhere: true,
        joinSplitBeforeOn: true,
        rightMargin: 100,
      }

      /** 按规则美化 SQL。rules 省略时用内置默认（跟 PL/SQL 的默认值一致）。 */
      const formatSql = (raw, rules) => {
        const r = rules ?? DEFAULT_FORMAT_RULES
        // 先把字符串字面量、注释抽成占位符 —— 否则里面的关键字会被大写，
        // 连字符串里的换行点也会被切开，SQL 语义就变了。
        const slots = []
        const hold = (m) => {
          slots.push(m)
          return '\u0001' + (slots.length - 1) + '\u0001'
        }
        const source = String(raw ?? '')
        let text = source
          .replace(/'([^']|'')*'/g, hold)
          .replace(/--[^\n]*/g, hold)
          .replace(/\/\*[\s\S]*?\*\//g, hold)
          .replace(/\s+/g, ' ')
          .trim()
        if (text === '') return ''
        const restore = (s) => s.replace(/\u0001(\d+)\u0001/g, (_, i) => slots[Number(i)] ?? '')

        // KeywordCase：1 大写 / 2 小写 / 0 保持原样
        const caseOf = (word) =>
          r.keywordCase === 2 ? word.toLowerCase() : r.keywordCase === 0 ? word : word.toUpperCase()
        for (const kw of SQL_KEYWORDS) {
          text = text.replace(new RegExp('\\b' + escapeRe(kw).replace(/\\ /g, '\\s+') + '\\b', 'gi'), (m) => caseOf(m))
        }

        // OnOneLineIfPossible：压成一行后不超右边界 → 就保持一行，只统一大小写。
        // 这里**不看原文是不是一行** —— PL/SQL 也是这样：短语句不管原来怎么写的，美化了还是一行。
        if (r.oneLineIfPossible && text.length <= r.rightMargin) return restore(text)

        // 换行点：WhereSplitAndOr 关掉就不拆 AND/OR；JoinSplitBeforeOn 关掉就不拆 ON
        const skip = new Set()
        if (!r.whereSplitAndOr) {
          skip.add('AND')
          skip.add('OR')
        }
        if (!r.joinSplitBeforeOn) skip.add('ON')
        // 裸 JOIN 前面可能已经带着 LEFT / RIGHT / INNER…（那些组合词也在 SQL_BREAKS 里，
        // 且排在前面）。护栏必须**紧贴在 JOIN 前面**：放在 \s+ 之前的话，那个位置往前看是
        // `LEFT`（不带空格），护栏永远不生效，`LEFT JOIN t` 就会被拆成 `LEFT` + `JOIN t`。
        const JOIN_QUALIFIERS = 'LEFT|RIGHT|FULL|INNER|CROSS|OUTER'
        for (const kw of SQL_BREAKS) {
          if (skip.has(kw)) continue
          const guard = kw === 'JOIN' ? '(?<!\\b(?:' + JOIN_QUALIFIERS + ')\\s)' : ''
          text = text.replace(
            new RegExp('\\s+' + guard + escapeRe(kw).replace(/\\ /g, '\\s+') + '\\s+', 'gi'),
            '\n' + caseOf(kw) + ' ',
          )
        }

        const pad = ' '.repeat(r.indent)
        const out = []
        for (const line of text.split('\n')) {
          const cur = line.trim()
          if (cur === '') continue
          const lead = cur.match(/^(AND|OR)\s+(.*)$/i)
          if (lead) {
            const under = r.andOrUnderWhere ? pad : ''
            if (r.andOrAfterExpression) {
              // AndOrAfterExpression=TRUE：连接词挂上一行末尾
              if (out.length > 0) out[out.length - 1] += ' ' + caseOf(lead[1])
              out.push(under + lead[2])
            } else {
              out.push(under + caseOf(lead[1]) + ' ' + lead[2])
            }
            continue
          }
          const parts = cur.split(/,\s*/)
          if (parts.length > 1) {
            if (r.commaAfter) {
              out.push(parts[0] + ',')
              for (let i = 1; i < parts.length; i += 1) {
                out.push(pad + parts[i] + (i === parts.length - 1 ? '' : ','))
              }
            } else {
              // CommaAfter=FALSE：逗号挪到下一项前面，并对齐缩进
              out.push(parts[0])
              for (let i = 1; i < parts.length; i += 1) {
                out.push((i === parts.length - 1 ? pad : pad + ', ') + parts[i])
              }
            }
            continue
          }
          out.push(cur)
        }
        return restore(out.join('\n'))
      }

      /** 缩写自动替换表（仿 PL/SQL Developer 的 AutoReplace，可在面板里改）。 */
      const DEFAULT_AUTO_REPLACES = [
        ['s*', 'SELECT * FROM'],
        ['sf', 'SELECT * FROM'],
        ['sc*', 'SELECT COUNT(*) FROM'],
        ['sc', 'SELECT COUNT(*) FROM'],
        ['s', 'SELECT'],
        ['f', 'FROM'],
        ['w', 'WHERE'],
        ['o', 'ORDER BY'],
        ['g', 'GROUP BY'],
        ['h', 'HAVING'],
        ['d', 'DELETE FROM'],
        ['i', 'INSERT INTO'],
        ['u', 'UPDATE'],
        ['c', 'COMMIT'],
      ]

      /**
       * 光标前那个词是缩写就替换；不是就返回 null。
       *
       * 空格是**触发键**：打 `sf` 再按空格 → 换成 `SELECT * FROM `。
       * 注意末尾那个空格是这里补的（不是值里带的），所以 shortcuts.txt 能保持
       * PL/SQL 的标准写法 `sf = SELECT * FROM`。
       */
      const applyAutoReplace = (text, caret, pairs) => {
        const before = text.slice(0, caret)
        const m = before.match(/([A-Za-z][A-Za-z0-9*_]*)$/)
        if (!m) return null
        const hit = (pairs ?? []).find(([key]) => key === m[1].toLowerCase())
        if (!hit) return null
        const start = caret - m[1].length
        // 展开内容 + 一个空格：光标落在空格之后，接着就能打下一个词
        const insert = hit[1] + ' '
        return { text: text.slice(0, start) + insert + text.slice(caret), caret: start + insert.length }
      }

      /**
       * 光标所在的子句，用来决定候选优先级：
       *   table          → 刚打完 FROM / JOIN，表名与视图优先
       *   select / where → SELECT、WHERE、ON、HAVING 后面，**函数优先**（count / sum / nvl 这类最常用）
       *   column         → 其他子句里，列名优先
       *   any            → 还没进任何子句，关键字与函数优先
       */
      const clauseContext = (text, caret) => {
        const before = text.slice(0, caret)
        const re = /\b(from|join|where|on|select|group\s+by|order\s+by|having|set|values|update|insert|delete)\b/gi
        let last = ''
        let m = re.exec(before)
        while (m !== null) {
          last = m[1].toLowerCase().replace(/\s+/g, ' ')
          m = re.exec(before)
        }
        if (last === 'from' || last === 'join' || last === 'update' || last === 'insert') return 'table'
        if (last === '') return 'any'
        // SELECT 后面还额外给「所有列」提示（见 suggestQualified）
        if (last === 'select') return 'select'
        if (last === 'where' || last === 'on' || last === 'having') return 'where'
        return 'column'
      }

      /**
       * 类别权重：表/视图 < 列 < 列别名 < 关键字 < 函数（具体对象比语法词更可能被选中）。
       * 只在「上下文分」打平之后才用到它，所以它表达的是同一子句内的通用偏好。
       */
      const KIND_RANK = { table: 0, column: 1, alias: 2, keyword: 3, function: 4 }

      /**
       * 上下文分（越小越靠前）。同一子句内可以分几档，不用只分「同类 / 不同类」：
       *   table   → 表名/视图
       *   where   → **别名**（写 `hi.` 最顺手）> 函数 > 其他
       *             注意 WHERE 之后的 `AND` / `OR` 最近的子句词仍是 WHERE，天然落到这一档
       *   select  → 函数 > 其他
       *   column  → 列名 > 其他
       *   any     → 关键字 / 函数 > 其他
       */
      const contextScore = (kind, context) => {
        if (context === 'table') return kind === 'table' ? 0 : 1
        if (context === 'where') {
          if (kind === 'alias') return 0
          if (kind === 'function') return 1
          return 2
        }
        if (context === 'select') return kind === 'function' ? 0 : 1
        if (context === 'column') return kind === 'column' ? 0 : 1
        return kind === 'keyword' || kind === 'function' ? 0 : 1
      }

      /**
       * 候选排序。打一个字母就会弹，顺序比数量重要 —— 想要的词得落在第一屏。
       * 依次比：前缀命中 > 上下文分（同一子句内可再分档）> 类别权重 > 名字短 > 字母序。
       */
      const rankCandidates = (items, prefix, context) =>
        items
          .map((it) => {
            const upper = it.name.toUpperCase()
            return {
              name: it.name,
              prefixHit: upper.startsWith(prefix) ? 0 : 1,
              ctxScore: contextScore(it.kind, context),
              kindRank: KIND_RANK[it.kind] ?? 9,
              len: upper.length,
              key: upper,
            }
          })
          .sort(
            (a, b) =>
              a.prefixHit - b.prefixHit ||
              a.ctxScore - b.ctxScore ||
              a.kindRank - b.kindRank ||
              a.len - b.len ||
              (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
          )
          .map((x) => x.name)

      /**
       * 光标前那个词的候选。打 1 个字符就开始提示（点号限定符另走 suggestQualified）。
       * entries 是 [{ name, kind }]，kind ∈ table / column / keyword / function。
       */
      const suggestCandidates = (text, caret, entries, context) => {
        const before = text.slice(0, caret)
        const m = before.match(/([A-Za-z_][A-Za-z0-9_$#]*)$/)
        if (!m) return []
        const prefix = m[1].toUpperCase()
        // 正在打的这个词本身像关键字吗（where / order / hav…）。
        // FROM 之后上下文是 table，这个判断决定了要不要保留关键字候选 ——
        // 否则打 where 打到一半，列表会因为「只留表名」瞬间清空（用户实测）。
        const typingKeyword =
          prefix.length >= 2 &&
          (entries ?? []).some((raw) => {
            const it = typeof raw === 'string' ? { name: raw, kind: 'keyword' } : raw
            return it.kind === 'keyword' && String(it.name).toUpperCase().startsWith(prefix)
          })
        const seen = new Set()
        const pool = []
        for (const raw of entries ?? []) {
          const it = typeof raw === 'string' ? { name: raw, kind: 'keyword' } : raw
          // FROM / JOIN 后面只该出现表 / 视图。列名、函数、别名在这里都是干扰，
          // 而且排序里「前缀命中」比「上下文」优先 —— 不过滤的话打 item 时
          // item_id（前缀命中）会把 hcm_item（中间包含）顶到第一屏外面。
          if (context === 'table' && it.kind !== 'table' && !(typingKeyword && it.kind === 'keyword')) continue
          const upper = String(it.name).toUpperCase()
          // 注意：**不跳过与输入完全相同的词**。你打小写 hcm_item、库里是大写 HCM_ITEM，
          // 跳过的话反而提示不出来 —— 而这正是最常发生的情况。
          if (seen.has(upper)) continue
          if (!upper.startsWith(prefix) && !upper.includes(prefix)) continue
          seen.add(upper)
          pool.push({ name: String(it.name), kind: it.kind })
        }
        return rankCandidates(pool, prefix, context).slice(0, 10)
      }

      /**
       * 带限定符的候选：光标停在 `a.` 或 `a.pre` 时，列出别名/表名 a 对应的列。
       * 这是 PL/SQL Developer 那种「对象.字段」提示。点号一敲就出。
       *
       * - 点号后**还没输入**时**保持表的列顺序**（就是字典里的 COLUMN_ID 顺序），
       *   不按字母序重排 —— 见列时按建表顺序更好找。
       * - 已经输入了前缀才做排序（前缀命中优先，然后短的在前）。
       * - SELECT 后面还多给一个 `(all)`（PL/SQL 的写法），选中插入 `*`；
       *   只在 SELECT 后面给，WHERE 后面写 `*` 没意义。
       */
      const suggestQualified = (text, caret, columnLookup, options) => {
        const before = text.slice(0, caret)
        const q = before.match(/([A-Za-z_][A-Za-z0-9_$#]*)\.([A-Za-z_][A-Za-z0-9_$#]*)?$/)
        if (!q) return null
        const cols = columnLookup ? columnLookup(q[1]) : null
        if (!cols || cols.length === 0) return null
        const prefix = (q[2] ?? '').toUpperCase()
        const pool = []
        const seen = new Set()
        for (const c of cols) {
          const name = String(c)
          const un = name.toUpperCase()
          if (seen.has(un)) continue
          if (prefix !== '' && !un.startsWith(prefix) && !un.includes(prefix)) continue
          seen.add(un)
          pool.push({ name, kind: 'column' })
        }
        const wantAll = options?.context === 'select' && prefix === ''
        // 没输入前缀：直接用字典顺序（sqlColumns 是按 COLUMN_ID 取的），不重排
        const ordered = prefix === '' ? pool.map((x) => x.name) : rankCandidates(pool, prefix, 'column')
        const list = ordered.slice(0, wantAll ? 9 : 10)
        if (!wantAll) return list
        // 选中 (all) 时**展开成所有列**（不是插一个 `*`）：`hi.item_id, hi.item_code, …`
        // 用 pool（全部列，没被 slice 截断），列名用界面显示形式（Oracle 系已转小写）
        const alias = String(q[1])
        const insertAll = pool.map((x) => alias + '.' + x.name).join(', ')
        return [{ name: '*', label: '(all)', insert: insertAll }, ...list]
      }

      /**
       * 从 SQL 文本里粗略解析出「别名 / 表名 → 真实表名」。
       * 只认 FROM / JOIN 后面的对象，够用于列提示；不追求完整语法分析。
       */
      const SQL_CLAUSE_WORDS = new Set([
        'ON', 'WHERE', 'GROUP', 'ORDER', 'HAVING', 'UNION', 'LEFT', 'RIGHT', 'INNER', 'OUTER',
        'FULL', 'CROSS', 'JOIN', 'AS', 'START', 'CONNECT', 'MINUS', 'INTERSECT', 'SET', 'VALUES',
      ])

      const parseSqlTables = (text) => {
        const map = {}
        const re = /\b(?:from|join)\s+([A-Za-z_][A-Za-z0-9_$#]*(?:\.[A-Za-z_][A-Za-z0-9_$#]*)?)(?:\s+(?:as\s+)?([A-Za-z_][A-Za-z0-9_$#]*))?/gi
        let m = re.exec(String(text ?? ''))
        while (m !== null) {
          const raw = m[1]
          const table = raw.includes('.') ? raw.split('.').pop() : raw
          map[table.toUpperCase()] = table
          const alias = m[2] ? m[2].replace(/^as$/i, '') : ''
          if (alias !== '' && !SQL_CLAUSE_WORDS.has(alias.toUpperCase())) map[alias.toUpperCase()] = table
          m = re.exec(String(text ?? ''))
        }
        return map
      }

      /** 把连接配置里的库种翻成数据浏览用的方言（http / 未知返回 null）。 */
      const dialectForConn = (conn) => dialectFor(conn?.driver)

      /** 用镜像 div 算光标坐标（把候选浮层贴在光标下方）。 */
      const caretPoint = (textarea) => {
        if (!textarea) return null
        const cs = window.getComputedStyle(textarea)
        const mirror = document.createElement('div')
        for (const prop of [
          'fontFamily',
          'fontSize',
          'fontWeight',
          'lineHeight',
          'letterSpacing',
          'textIndent',
          'padding',
          'border',
          'boxSizing',
          'width',
          'whiteSpace',
          'wordWrap',
        ]) {
          mirror.style[prop] = cs[prop]
        }
        mirror.style.position = 'absolute'
        mirror.style.visibility = 'hidden'
        mirror.style.whiteSpace = 'pre-wrap'
        mirror.style.wordWrap = 'break-word'
        mirror.style.height = 'auto'
        mirror.style.top = '0'
        mirror.style.left = '0'
        mirror.textContent = textarea.value.slice(0, textarea.selectionStart)
        const marker = document.createElement('span')
        marker.textContent = '\u200b'
        mirror.appendChild(marker)
        document.body.appendChild(mirror)
        const rect = textarea.getBoundingClientRect()
        const lineHeight = parseInt(cs.lineHeight, 10) || 18
        const point = {
          x: rect.left + marker.offsetLeft - textarea.scrollLeft,
          y: rect.top + marker.offsetTop - textarea.scrollTop + lineHeight,
        }
        document.body.removeChild(mirror)
        return point
      }

      /**
       * 语法高亮配色（面板里可改，存 localStorage）。默认按白底配色。
       *
       * 这六个数是从实际用着顺眼的那版面板里逐像素量出来的（截图缩放没有污染色值）：
       * 关键字青灰绿、注释红且斜体、字符串与数字蓝、符号深蓝、自定义紫。
       */
      const DEFAULT_HL_STYLE = {
        enabled: true,
        keyword: { color: '#447e7f', bold: false, italic: false, bg: '' },
        comment: { color: '#de3323', bold: false, italic: true, bg: '' },
        string: { color: '#2c1af4', bold: false, italic: false, bg: '' },
        number: { color: '#2c1af4', bold: false, italic: false, bg: '' },
        symbol: { color: '#11077a', bold: false, italic: false, bg: '' },
        custom: { color: '#71187b', bold: false, italic: false, bg: '' },
        customWords: [],
      }

      
      /** 深色主题下的默认高亮色（浅色那套在白底之外的深色底上读不清）。 */
      const DEFAULT_HL_STYLE_DARK = {
        enabled: true,
        keyword: { color: '#6fd3d4', bold: false, italic: false, bg: '' },
        comment: { color: '#8f8f96', bold: false, italic: true, bg: '' },
        string: { color: '#7fb2ff', bold: false, italic: false, bg: '' },
        number: { color: '#f0a35e', bold: false, italic: false, bg: '' },
        symbol: { color: '#d6d6db', bold: false, italic: false, bg: '' },
        custom: { color: '#c58bff', bold: false, italic: false, bg: '' },
        customWords: [],
      }

      /** 当前主题下的默认高亮样式。 */
      const defaultHlStyle = (mode) => (mode === 'light' ? DEFAULT_HL_STYLE : DEFAULT_HL_STYLE_DARK)

      /** 高亮类别（面板里按这个顺序列）。 */
      const HL_KINDS = [
        ['keyword', '关键字'],
        ['comment', '注释'],
        ['string', '字符串'],
        ['number', '数字'],
        ['symbol', '符号'],
        ['custom', '自定义'],
      ]

      /**
       * 高亮配色按主题分开存：深色、浅色各一把键。
       *
       * 旧版只有一份 `dsh-db-console.hlStyle`，且默认色是给白底编辑器调的
       * （符号 #11077a / 字符串 #2c1af4）。深色主题下沿用这套就会变成
       * 深字压深底 —— 所以旧键只沿用「开关」与「自定义关键字」，
       * 颜色回到当前主题的默认值。
       */
      const HL_STORE_KEY = (mode) => 'dsh-db-console.hlStyle.' + (mode === 'light' ? 'light' : 'dark')
      const HL_LEGACY_KEY = 'dsh-db-console.hlStyle'

      /** 与当前主题默认值逐类合并：存档里缺的字段不会把默认值覆盖成 undefined。 */
      const mergeHlStyle = (fallback, saved) => {
        const out = { ...fallback }
        if (!saved || typeof saved !== 'object') return out
        if (typeof saved.enabled === 'boolean') out.enabled = saved.enabled
        if (Array.isArray(saved.customWords)) out.customWords = saved.customWords.map(String)
        for (const [kind] of HL_KINDS) {
          const cfg = saved[kind]
          if (!cfg || typeof cfg !== 'object') continue
          out[kind] = {
            color: typeof cfg.color === 'string' ? cfg.color : fallback[kind].color,
            bg: typeof cfg.bg === 'string' ? cfg.bg : fallback[kind].bg,
            bold: !!cfg.bold,
            italic: !!cfg.italic,
          }
        }
        return out
      }

      /** 读当前主题那套配色；没有就迁移旧键（只保留开关与自定义关键字）。 */
      const loadHlStyle = (mode) => {
        const fallback = defaultHlStyle(mode)
        try {
          const raw = window.localStorage.getItem(HL_STORE_KEY(mode))
          if (raw) return mergeHlStyle(fallback, JSON.parse(raw))
          const legacyRaw = window.localStorage.getItem(HL_LEGACY_KEY)
          if (legacyRaw) {
            const old = JSON.parse(legacyRaw)
            const kept = {
              ...fallback,
              enabled: old?.enabled !== false,
              customWords: Array.isArray(old?.customWords) ? old.customWords.map(String) : [],
            }
            window.localStorage.setItem(HL_STORE_KEY(mode), JSON.stringify(kept))
            window.localStorage.removeItem(HL_LEGACY_KEY)
            return kept
          }
        } catch {
          // localStorage 不可用或值损坏：直接用当前主题默认
        }
        return fallback
      }

      const escHtml = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

      /**
       * SQL 高亮：切成 注释 / 字符串 / 数字 / 词 / 符号 五类。
       * textarea 的文字设为透明，下面垫这层 HTML —— 所以必须转义。
       * errorRange 是执行报错定位到的词，画红色波浪线（就是 PL/SQL Developer 那个效果）。
       */
      const highlightSql = (sql, style, errorRange) => {
        const s = style ?? DEFAULT_HL_STYLE
        const text = String(sql ?? '')
        if (!s.enabled) return escHtml(text) + '\n'
        const paint = (chunk, kind) => {
          const cfg = s[kind]
          if (!cfg) return escHtml(chunk)
          const css = []
          if (cfg.color) css.push('color:' + cfg.color)
          if (cfg.bg) css.push('background:' + cfg.bg)
          if (cfg.bold) css.push('font-weight:600')
          if (cfg.italic) css.push('font-style:italic')
          if (css.length === 0) return escHtml(chunk)
          return '<span style="' + css.join(';') + '">' + escHtml(chunk) + '</span>'
        }
        /** 这个词正好落在报错位置上就套一层红线。 */
        const mark = (html, from, len) =>
          errorRange && from >= errorRange.start && from + len <= errorRange.end
            ? '<span class="dbc-sql-error">' + html + '</span>'
            : html
        const keywords = new Set(SQL_KEYWORDS.map((k) => k.toUpperCase()))
        const custom = new Set((s.customWords ?? []).map((w) => String(w).toUpperCase()))
        // 每次新建正则，避免 lastIndex 残留
        const re = /(--[^\n]*|\/\*[\s\S]*?\*\/)|('(?:[^']|'')*')|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][A-Za-z0-9_$#]*)|([^\sA-Za-z0-9_$#]+)/g
        let out = ''
        let last = 0
        let m = re.exec(text)
        while (m !== null) {
          if (m.index > last) out += escHtml(text.slice(last, m.index))
          if (m[1]) out += mark(paint(m[1], 'comment'), m.index, m[0].length)
          else if (m[2]) out += mark(paint(m[2], 'string'), m.index, m[0].length)
          else if (m[3]) out += mark(paint(m[3], 'number'), m.index, m[0].length)
          else if (m[4]) {
            const up = m[4].toUpperCase()
            if (custom.has(up)) out += mark(paint(m[4], 'custom'), m.index, m[0].length)
            else if (keywords.has(up)) out += mark(paint(m[4], 'keyword'), m.index, m[0].length)
            else out += mark(escHtml(m[4]), m.index, m[0].length)
          } else if (m[5]) out += mark(paint(m[5], 'symbol'), m.index, m[0].length)
          last = m.index + m[0].length
          m = re.exec(text)
        }
        if (last < text.length) out += escHtml(text.slice(last))
        // 末尾补一个换行，保证最后一行的高度与 textarea 一致
        return out + '\n'
      }

      /**
       * 从数据库报错里挖出「可能有问题的标识符」，用来在编辑器里画红线。
       * 各家措辞不同，这里只认最典型的几种；认不出就不标（宁可不标，也别乱标）。
       */
      const SQL_ERROR_PATTERNS = [
        // 达梦 DM：`Invalid table or view name [HCM_PLANT1]`（方括号，前面常跟 -2106 Error in line: 1）
        [/Invalid (?:table|view|column) or view name\s*\[([^\]]+)\]/i, 1],
        [/Invalid (?:table|view|column|identifier) name\s*\[([^\]]+)\]/i, 1],
        [/无效的(?:表|视图|列)名\s*\[?([^\]\s]+)\]?/i, 1],
        // Oracle / 达梦：ORA-00904: "III": invalid identifier
        [/(?:ORA|PLS)-\d{5}:\s*"([^"]+)"/i, 1],
        // MySQL：Unknown column 'iii' in 'where clause'
        [/Unknown column '([^']+)'/i, 1],
        [/Unknown table '([^']+)'/i, 1],
        [/Table '([^']+)' doesn't exist/i, 1],
        [/Unknown database '([^']+)'/i, 1],
        // PostgreSQL：column "iii" does not exist
        [/column "([^"]+)" does not exist/i, 1],
        [/relation "([^"]+)" does not exist/i, 1],
        [/schema "([^"]+)" does not exist/i, 1],
        // SQLite / 通用
        [/no such (?:column|table):\s*([A-Za-z_][A-Za-z0-9_$#.]*)/i, 1],
        [/undefined (?:column|table|function)\s*:?\s*'?([A-Za-z_][A-Za-z0-9_$#]*)'?/i, 1],
      ]

      /**
       * 数据库报错往往是**一大段带 SQL 和调用栈的文本**（达梦尤其长），
       * 真正有信息量的只有一两行。这里把它压成一句：
       * 按优先级找含错误码 / 关键短语的行，找不到就取第一行并截断。
       */
      const SQL_ERROR_KEY_LINES = [
        /Invalid (?:table|view|column) or view name\s*\[[^\]]+\]/i,
        /Invalid (?:table|view|column|identifier) name\s*\[[^\]]+\]/i,
        /(?:ORA|PLS)-\d{5}[^\n]*/i,
        /\bMY-\d{4}[^\n]*/i,
        /-?\d{4} Error in line[^\n]*/i,
        /Unknown (?:column|table|database)[^\n]*/i,
        /(?:column|relation|schema) "[^"]+" does not exist/i,
        /syntax error[^\n]*/i,
        /missing (?:keyword|expression)[^\n]*/i,
        /表或视图不存在[^\n]*/i,
        /无效的[^\n]*/i,
      ]

      const condenseSqlError = (message) => {
        const text = String(message ?? '')
        const lines = text
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line !== '')
        for (const re of SQL_ERROR_KEY_LINES) {
          const hit = lines.find((line) => re.test(line))
          if (hit) return hit.length > 240 ? hit.slice(0, 240) + '…' : hit
        }
        const first = lines[0] ?? text
        return first.length > 240 ? first.slice(0, 240) + '…' : first
      }

      /** 报错 → { word, code }；word 为空表示没认出来。 */
      const parseSqlError = (message) => {
        const text = String(message ?? '')
        const codeMatch = text.match(/\b(ORA-\d{5}|PLS-\d{5}|MY-\d{4}|ERROR \d{4}|SQLSTATE[\s:]*[0-9A-Z]+)\b/i)
        const code = codeMatch ? codeMatch[1] : ''
        for (const [re, group] of SQL_ERROR_PATTERNS) {
          const m = text.match(re)
          if (m && m[group]) {
            // 可能是 schema.table.column，取最后一段当标识符
            const raw = String(m[group]).includes('.') ? String(m[group]).split('.').pop() : String(m[group])
            return { word: raw, code }
          }
        }
        return { word: '', code }
      }

      /**
       * 在 SQL 里找这个标识符出现的位置，取**第一个**匹配。
       * 返回 { start, end }（供镜像层画红线），找不到返回 null。
       */
      const findWordRange = (sql, word) => {
        const text = String(sql ?? '')
        const w = String(word ?? '').trim()
        if (w === '') return null
        const escaped = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const re = new RegExp('(^|[^A-Za-z0-9_$#])(' + escaped + ')(?![A-Za-z0-9_$#])', 'i')
        const m = re.exec(text)
        if (!m) return null
        const start = m.index + m[1].length
        return { start, end: start + m[2].length }
      }

      /**
       * 按分号把脚本拆成多条语句（引号、行注释、块注释里的分号不算）。
       *
       * 为什么要拆：host 的 classify() 见到「多语句」会保守地整段判成写
       * （防 `SELECT 1; DELETE ...` 这类一次执行完的写法），于是只读连接上
       * 两条 SELECT 也会被当成写拒绝。面板一次执行多条时逐条送过去，
       * 每条独立判定 —— 只读的多条 SELECT 能跑，写语句照样被拦。
       *
       * PL/SQL 匿名块（BEGIN / DECLARE ... END;）不在这里处理：调用方看到
       * 这类语句会退回「整段执行」，交给原来的判定。
       *
       * 返回 [{ text, start, end }]；start/end 是这条语句在原文里的绝对位置，
       * 执行报错要画红线时用得到。
       */
      const splitSqlStatements = (sql) => {
        const text = String(sql ?? '')
        const out = []
        let from = 0
        let i = 0
        while (i < text.length) {
          const ch = text[i]
          if (ch === "'" || ch === '"' || ch === '`') {
            const quote = ch
            i += 1
            while (i < text.length) {
              if (text[i] === quote) {
                if (text[i + 1] === quote) {
                  i += 2
                  continue
                }
                i += 1
                break
              }
              i += 1
            }
            continue
          }
          if (ch === '-' && text[i + 1] === '-') {
            while (i < text.length && text[i] !== '\n') i += 1
            continue
          }
          if (ch === '/' && text[i + 1] === '*') {
            const closed = text.indexOf('*/', i + 2)
            i = closed === -1 ? text.length : closed + 2
            continue
          }
          if (ch === ';') {
            const raw = text.slice(from, i)
            const lead = raw.length - raw.trimStart().length
            const body = raw.trim()
            if (body !== '') out.push({ text: body, start: from + lead, end: i })
            from = i + 1
          }
          i += 1
        }
        const tailRaw = text.slice(from)
        const tailLead = tailRaw.length - tailRaw.trimStart().length
        const tail = tailRaw.trim()
        if (tail !== '') out.push({ text: tail, start: from + tailLead, end: text.length })
        return out
      }

      /** 多语句执行的汇总文案：第几条、返回多少行 / 影响多少行。 */
      const summaryOfResults = (results) =>
        results
          .map((item, index) => {
            if (item.columns) return '第 ' + (index + 1) + ' 条 ' + (item.rows ?? []).length + ' 行'
            return '第 ' + (index + 1) + ' 条影响 ' + (item.affectedRows ?? 0) + ' 行'
          })
          .join(' · ')

      /**
       * PL/SQL Developer 的 shortcuts.txt：`缩写 = 展开`。
       *
       * 标准写法是 `sf = SELECT * FROM` —— 等号**两侧各一个空格是格式**，不属于展开内容，
       * 所以两边都 trim 掉。展开后那个分隔空格由 applyAutoReplace 补（见下），
       * 这样文件能保持标准写法，展开结果同样是 `SELECT * FROM `（带尾空格）。
       */
      const parseShortcutFile = (text) =>
        String(text ?? '')
          .split('\n')
          .map((line) => line.replace(/\r$/, ''))
          .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'))
          .map((line) => {
            const eq = line.indexOf('=')
            if (eq < 0) return null
            // 缩写与展开内容都 trim：`sf = SELECT * FROM` → ['sf', 'SELECT * FROM']
            return [line.slice(0, eq).trim().toLowerCase(), line.slice(eq + 1).trim()]
          })
          .filter(Boolean)

      /** 拼回 shortcuts.txt 的文本形式。 */
      const stringifyShortcuts = (pairs) => pairs.map(([k, v]) => k + ' = ' + v).join('\n')

      /**
       * 数据浏览的库种方言。
       * 数据字典与分页写法各家不同，不能混用：
       *   Oracle   ALL_TABLES / ALL_TAB_COLUMNS / ROWNUM 分页
       *   MySQL    information_schema + LIMIT / OFFSET
       *   Postgres information_schema + pg_catalog + LIMIT / OFFSET
       * 达梦（dm）兼容 Oracle 语法，直接复用 oracle；http 是 HTTP 封装，不支持。
       */
      const BROWSE_DIALECTS = {
        oracle: {
          label: 'Oracle',
          quote: (id) => '"' + String(id).replace(/"/g, '""') + '"',
          currentUserSql: 'SELECT USER AS U FROM DUAL',
          schemasSql: () =>
            "SELECT DISTINCT OWNER AS O FROM ALL_TABLES WHERE OWNER NOT IN ('" +
            SYS_SCHEMAS.join("','") +
            "') ORDER BY OWNER",
          /** 返回 [对象名, TABLE|VIEW, 对象注释] */
          listSql: (who) => {
            const w = String(who).replace(/'/g, "''")
            return who === ''
              ? "SELECT t.TABLE_NAME AS T, 'TABLE' AS K, c.COMMENTS AS C FROM USER_TABLES t" +
                  ' LEFT JOIN USER_TAB_COMMENTS c ON c.TABLE_NAME = t.TABLE_NAME' +
                  " UNION ALL SELECT v.VIEW_NAME AS T, 'VIEW' AS K, c.COMMENTS AS C FROM USER_VIEWS v" +
                  ' LEFT JOIN USER_TAB_COMMENTS c ON c.TABLE_NAME = v.VIEW_NAME ORDER BY 1'
              : "SELECT t.TABLE_NAME AS T, 'TABLE' AS K, c.COMMENTS AS C FROM ALL_TABLES t" +
                  ' LEFT JOIN ALL_TAB_COMMENTS c ON c.OWNER = t.OWNER AND c.TABLE_NAME = t.TABLE_NAME' +
                  " WHERE t.OWNER = '" +
                  w +
                  "' UNION ALL SELECT v.VIEW_NAME AS T, 'VIEW' AS K, c.COMMENTS AS C FROM ALL_VIEWS v" +
                  ' LEFT JOIN ALL_TAB_COMMENTS c ON c.OWNER = v.OWNER AND c.TABLE_NAME = v.VIEW_NAME' +
                  " WHERE v.OWNER = '" +
                  w +
                  "' ORDER BY 1"
          },
          /** 返回 [列名, 类型(带长度), 可空 Y/N, 字段注释] */
          columnsSql: (who, name) => {
            const w = String(who).replace(/'/g, "''")
            const t = String(name).replace(/'/g, "''")
            return who === ''
              ? 'SELECT c.COLUMN_NAME, ' +
                  COLUMN_TYPE_EXPR +
                  ' AS DATA_TYPE, c.NULLABLE, m.COMMENTS FROM USER_TAB_COLUMNS c' +
                  ' LEFT JOIN USER_COL_COMMENTS m ON m.TABLE_NAME = c.TABLE_NAME AND m.COLUMN_NAME = c.COLUMN_NAME' +
                  " WHERE c.TABLE_NAME = '" +
                  t +
                  "' ORDER BY c.COLUMN_ID"
              : 'SELECT c.COLUMN_NAME, ' +
                  COLUMN_TYPE_EXPR +
                  ' AS DATA_TYPE, c.NULLABLE, m.COMMENTS FROM ALL_TAB_COLUMNS c' +
                  ' LEFT JOIN ALL_COL_COMMENTS m ON m.OWNER = c.OWNER AND m.TABLE_NAME = c.TABLE_NAME AND m.COLUMN_NAME = c.COLUMN_NAME' +
                  " WHERE c.OWNER = '" +
                  w +
                  "' AND c.TABLE_NAME = '" +
                  t +
                  "' ORDER BY c.COLUMN_ID"
          },
          pkSql: (who, name) => {
            const w = String(who).replace(/'/g, "''")
            const t = String(name).replace(/'/g, "''")
            return who === ''
              ? 'SELECT cc.COLUMN_NAME AS C FROM USER_CONSTRAINTS cs' +
                  ' JOIN USER_CONS_COLUMNS cc ON cc.CONSTRAINT_NAME = cs.CONSTRAINT_NAME' +
                  " WHERE cs.TABLE_NAME = '" +
                  t +
                  "' AND cs.CONSTRAINT_TYPE = 'P' ORDER BY cc.POSITION"
              : 'SELECT cc.COLUMN_NAME AS C FROM ALL_CONSTRAINTS cs' +
                  ' JOIN ALL_CONS_COLUMNS cc ON cc.OWNER = cs.OWNER AND cc.CONSTRAINT_NAME = cs.CONSTRAINT_NAME' +
                  " WHERE cs.OWNER = '" +
                  w +
                  "' AND cs.TABLE_NAME = '" +
                  t +
                  "' AND cs.CONSTRAINT_TYPE = 'P' ORDER BY cc.POSITION"
          },
          indexSql: (who, name) => {
            const w = String(who).replace(/'/g, "''")
            const t = String(name).replace(/'/g, "''")
            return who === ''
              ? 'SELECT i.INDEX_NAME AS N, i.UNIQUENESS AS U, ic.COLUMN_NAME AS C FROM USER_INDEXES i' +
                  ' JOIN USER_IND_COLUMNS ic ON ic.INDEX_NAME = i.INDEX_NAME' +
                  " WHERE i.TABLE_NAME = '" +
                  t +
                  "' ORDER BY i.INDEX_NAME, ic.COLUMN_POSITION"
              : 'SELECT i.INDEX_NAME AS N, i.UNIQUENESS AS U, ic.COLUMN_NAME AS C FROM ALL_INDEXES i' +
                  ' JOIN ALL_IND_COLUMNS ic ON ic.INDEX_OWNER = i.OWNER AND ic.INDEX_NAME = i.INDEX_NAME' +
                  " WHERE i.TABLE_OWNER = '" +
                  w +
                  "' AND i.TABLE_NAME = '" +
                  t +
                  "' ORDER BY i.INDEX_NAME, ic.COLUMN_POSITION"
          },
          /** ROWNUM 先于 ORDER BY 生效，排序必须包一层；分页再用 ROWNUM 区间。 */
          page: (core, offset, limit, hasOrder) => {
            const ordered = hasOrder ? 'SELECT * FROM (' + core + ')' : core
            if (offset === 0) return 'SELECT * FROM (' + ordered + ') WHERE ROWNUM <= ' + limit
            return (
              'SELECT * FROM (SELECT a.*, ROWNUM AS DBC_RN FROM (' +
              ordered +
              ') a WHERE ROWNUM <= ' +
              (offset + limit) +
              ') WHERE DBC_RN > ' +
              offset
            )
          },
        },
        mysql: {
          label: 'MySQL',
          quote: (id) => '`' + String(id).replace(/`/g, '``') + '`',
          currentUserSql: 'SELECT DATABASE() AS U',
          schemasSql: () => 'SELECT SCHEMA_NAME AS O FROM information_schema.SCHEMATA ORDER BY SCHEMA_NAME',
          listSql: (who) => {
            const w = String(who).replace(/'/g, "''")
            return (
              'SELECT TABLE_NAME AS T,' +
              " CASE WHEN TABLE_TYPE = 'VIEW' THEN 'VIEW' ELSE 'TABLE' END AS K," +
              " COALESCE(TABLE_COMMENT, '') AS C FROM information_schema.TABLES" +
              " WHERE TABLE_SCHEMA = '" +
              w +
              "' ORDER BY TABLE_NAME"
            )
          },
          columnsSql: (who, name) => {
            const w = String(who).replace(/'/g, "''")
            const t = String(name).replace(/'/g, "''")
            return (
              'SELECT COLUMN_NAME, COLUMN_TYPE AS DATA_TYPE,' +
              " IF(IS_NULLABLE = 'YES', 'Y', 'N') AS NULLABLE, COALESCE(COLUMN_COMMENT, '') AS COMMENTS" +
              ' FROM information_schema.COLUMNS' +
              " WHERE TABLE_SCHEMA = '" +
              w +
              "' AND TABLE_NAME = '" +
              t +
              "' ORDER BY ORDINAL_POSITION"
            )
          },
          pkSql: (who, name) => {
            const w = String(who).replace(/'/g, "''")
            const t = String(name).replace(/'/g, "''")
            return (
              'SELECT COLUMN_NAME AS C FROM information_schema.KEY_COLUMN_USAGE' +
              " WHERE TABLE_SCHEMA = '" +
              w +
              "' AND TABLE_NAME = '" +
              t +
              "' AND CONSTRAINT_NAME = 'PRIMARY' ORDER BY ORDINAL_POSITION"
            )
          },
          indexSql: (who, name) => {
            const w = String(who).replace(/'/g, "''")
            const t = String(name).replace(/'/g, "''")
            return (
              'SELECT INDEX_NAME AS N, IF(NON_UNIQUE = 0, ' +
              "'UNIQUE', '') AS U, COLUMN_NAME AS C FROM information_schema.STATISTICS" +
              " WHERE TABLE_SCHEMA = '" +
              w +
              "' AND TABLE_NAME = '" +
              t +
              "' ORDER BY INDEX_NAME, SEQ_IN_INDEX"
            )
          },
          // MySQL 的 LIMIT / OFFSET 直接接在 ORDER BY 后面，语义就是先排后取
          page: (core, offset, limit) => core + ' LIMIT ' + limit + (offset > 0 ? ' OFFSET ' + offset : ''),
        },
        postgres: {
          label: 'PostgreSQL',
          quote: (id) => '"' + String(id).replace(/"/g, '""') + '"',
          currentUserSql: 'SELECT current_database() AS U',
          schemasSql: () =>
            'SELECT schema_name AS O FROM information_schema.schemata' +
            " WHERE schema_name NOT IN ('pg_catalog', 'information_schema') ORDER BY schema_name",
          listSql: (who) => {
            const w = String(who).replace(/'/g, "''")
            return (
              'SELECT c.relname AS T,' +
              " CASE WHEN c.relkind IN ('v', 'm') THEN 'VIEW' ELSE 'TABLE' END AS K," +
              " COALESCE(d.description, '') AS C" +
              ' FROM pg_class c' +
              ' JOIN pg_namespace n ON n.oid = c.relnamespace' +
              ' LEFT JOIN pg_description d ON d.objoid = c.oid AND d.objsubid = 0' +
              " WHERE n.nspname = '" +
              w +
              "' AND c.relkind IN ('r', 'p', 'v', 'm') ORDER BY c.relname"
            )
          },
          columnsSql: (who, name) => {
            const w = String(who).replace(/'/g, "''")
            const t = String(name).replace(/'/g, "''")
            return (
              'SELECT a.attname AS COLUMN_NAME, format_type(a.atttypid, a.atttypmod) AS DATA_TYPE,' +
              " CASE WHEN a.attnotnull THEN 'N' ELSE 'Y' END AS NULLABLE, COALESCE(d.description, '') AS COMMENTS" +
              ' FROM pg_attribute a' +
              ' JOIN pg_class c ON c.oid = a.attrelid' +
              ' JOIN pg_namespace n ON n.oid = c.relnamespace' +
              ' LEFT JOIN pg_description d ON d.objoid = a.attrelid AND d.objsubid = a.attnum' +
              " WHERE n.nspname = '" +
              w +
              "' AND c.relname = '" +
              t +
              "' AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum"
            )
          },
          pkSql: (who, name) => {
            const w = String(who).replace(/'/g, "''")
            const t = String(name).replace(/'/g, "''")
            return (
              'SELECT a.attname AS C FROM pg_index i' +
              ' JOIN pg_class c ON c.oid = i.indrelid' +
              ' JOIN pg_namespace n ON n.oid = c.relnamespace' +
              ' JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY(i.indkey)' +
              " WHERE i.indisprimary AND n.nspname = '" +
              w +
              "' AND c.relname = '" +
              t +
              "'"
            )
          },
          indexSql: (who, name) => {
            const w = String(who).replace(/'/g, "''")
            const t = String(name).replace(/'/g, "''")
            return (
              'SELECT ic.relname AS N,' +
              " CASE WHEN i.indisunique THEN 'UNIQUE' ELSE '' END AS U, a.attname AS C" +
              ' FROM pg_index i' +
              ' JOIN pg_class c ON c.oid = i.indrelid' +
              ' JOIN pg_class ic ON ic.oid = i.indexrelid' +
              ' JOIN pg_namespace n ON n.oid = c.relnamespace' +
              ' JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY(i.indkey)' +
              " WHERE n.nspname = '" +
              w +
              "' AND c.relname = '" +
              t +
              "' ORDER BY ic.relname"
            )
          },
          page: (core, offset, limit) => core + ' LIMIT ' + limit + (offset > 0 ? ' OFFSET ' + offset : ''),
        },
      }

      /**
       * 取某个连接的方言；未知库种返回 null（数据浏览不可用）。
       *
       * 三家复用别的方言：
       *   - dm（达梦直连）→ oracle（达梦兼容 Oracle 语法与数据字典）
       *   - http（HTTP 网关）→ oracle。这条通道虽然是 HTTP 封装、不直连数据库，
       *     但实测允许任意 SELECT，所以能用 `USER_TABLES` / `USER_TAB_COLUMNS` /
       *     `USER_CONSTRAINTS` / `USER_INDEXES` / `USER_VIEWS` 查数据字典拿元数据
       *     （`ROWNUM <= 5000` 实测返回全部 4340 张表，没有行数截断）。
       *   - mariadb → mysql（数据字典与分页语法同源）
       */
      const dialectFor = (driver) => {
        const id = String(driver ?? '').toLowerCase()
        if (id === 'dm') return { id: 'oracle', ...BROWSE_DIALECTS.oracle, label: '达梦 DM（走 Oracle 方言）' }
        if (id === 'http') return { id: 'oracle', ...BROWSE_DIALECTS.oracle, label: 'HTTP 网关（走 Oracle 方言）' }
        // MariaDB 与 MySQL 在插件里是两个库种，但数据字典/分页语法同源，共用一套方言
        if (id === 'mariadb') return { id: 'mariadb', ...BROWSE_DIALECTS.mysql, label: 'MariaDB' }
        return BROWSE_DIALECTS[id] ? { id, ...BROWSE_DIALECTS[id] } : null
      }

      /**
       * 操作符下拉：收起时只显示符号（=、<>、LIKE…），展开时「符号 + 中文」。
       * 原生 select 做不到「选中显示一套、列表显示另一套」，所以自己画一个。
       */
      function OperatorSelect(props) {
        const { value, onChange } = props
        const [open, setOpen] = useState(false)
        const found = FILTER_OPERATORS.find(([op]) => op === value)
        return h(
          'div',
          { className: 'dbc-opsel' },
          h(
            'button',
            {
              type: 'button',
              className: 'dbc-select sm dbc-opbtn',
              'aria-label': '操作符',
              'aria-expanded': open,
              onClick: () => setOpen(!open),
            },
            found ? found[0] : String(value ?? ''),
            h('span', { className: 'dbc-opcaret' }, '▾'),
          ),
          open
            ? [
                h('div', { key: 'mask', className: 'dbc-colmenu-mask', onClick: () => setOpen(false) }),
                h(
                  'div',
                  { key: 'fly', className: 'dbc-colfly' },
                  FILTER_OPERATORS.map(([op, cn]) =>
                    h(
                      'div',
                      {
                        key: op,
                        className: 'dbc-colmenu-item' + (op === value ? ' active' : ''),
                        onClick: () => {
                          onChange(op)
                          setOpen(false)
                        },
                      },
                      h('span', { className: 'dbc-opsym' }, op),
                      h('span', { className: 'dbc-opcn' }, cn),
                    ),
                  ),
                ),
              ]
            : null,
        )
      }

      /** 复制到剪贴板：优先 async API，失败退回 textarea + execCommand（Electron 里偶发不可用）。 */
      const copyText = async (text) => {
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text)
            return true
          }
        } catch {
          // 落到下面的兜底
        }
        try {
          const ta = document.createElement('textarea')
          ta.value = text
          ta.style.position = 'fixed'
          ta.style.opacity = '0'
          document.body.appendChild(ta)
          ta.select()
          const ok = document.execCommand('copy')
          document.body.removeChild(ta)
          return ok
        } catch {
          return false
        }
      }

      /** CSV 单元格：按 RFC4180 转义（含引号/逗号/换行的才加引号）。 */
      const csvCell = (v) => {
        if (v === null || v === undefined) return ''
        const s = typeof v === 'string' ? v : String(v)
        return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
      }
      /** 把二维数据写成 CSV；首行是列名。 */
      const rowsToCsv = (columns, rows) =>
        [columns.map(csvCell).join(',')].concat(rows.map((r) => columns.map((_, i) => csvCell(r[i])).join(','))).join('\r\n')
      /** 触发一次浏览器下载（Blob + a[download]，不经过宿主）。 */
      const downloadText = (filename, text, mime) => {
        try {
          const blob = new Blob([text], { type: mime + ';charset=utf-8' })
          const url = URL.createObjectURL(blob)
          const a = document.createElement('a')
          a.href = url
          a.download = filename
          document.body.appendChild(a)
          a.click()
          document.body.removeChild(a)
          window.setTimeout(() => URL.revokeObjectURL(url), 2000)
          return true
        } catch {
          return false
        }
      }
      /** 导出文件名里的时间戳：20261208-153012 */
      const exportStamp = () => {
        const d = new Date()
        const p = (n) => String(n).padStart(2, '0')
        return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds())
      }

      /**
       * 统一字号与图标：面板内所有文字 13px、所有 SVG 图标 16px。
       * !important 是为了压掉各处内联的 10/11/12px（内联样式优先级高于普通规则）。
       */
      const UNIFY_CSS = [
        '.dbc-root, .dbc-root *{font-size:13px !important;}',
        '.dbc-root svg{width:16px;height:16px;}',
        // 层级：正文/控件 13、次要 12、徽标 11；结构小符号保持原尺寸
        '.dbc-root .dbc-table th,.dbc-root .dbc-th-rowno,.dbc-root .dbc-cell-rowno,',
        '.dbc-root .dbc-muted,.dbc-root .dbc-tcount,.dbc-root .dbc-sqldoc-conn,.dbc-root .dbc-tempty,',
        '.dbc-root .dbc-objkind,.dbc-root .dbc-errtoggle,.dbc-root .dbc-errfull,.dbc-root .dbc-builder-label,',
        '.dbc-root .dbc-colmenu-title,.dbc-root .dbc-cellmenu-title,.dbc-root .dbc-advtitle,.dbc-root .dbc-conn,',
        '.dbc-root .dbc-sqlresults-empty{font-size:12px !important;}',
        '.dbc-root .dbc-badge,.dbc-root .dbc-tmode,.dbc-root .dbc-tbadge{font-size:11px !important;}',
        '.dbc-root .dbc-badge{padding:1px 5px;line-height:1.5;}',
        '.dbc-root .dbc-tmode{padding:0 5px;line-height:15px;}',
        '.dbc-root .dbc-pick-caret{font-size:10px !important;}',
        '.dbc-root .dbc-opcaret{font-size:9px !important;}',
        '.dbc-root .dbc-opcn{font-size:10px !important;}',
      ].join('')

      /** 滚动容器：统一挂 .dbc-scrollbox（原生滚动条，稳定优先）。 */
      function ScrollBox(props) {
        const { className, children, ...rest } = props
        return h(
          'div',
          Object.assign({}, rest, { className: (className ? className + ' ' : '') + 'dbc-scrollbox' }),
          children,
        )
      }

      function DataTable(props) {
        // maxHeight：调用方自己给的高度上限（SQL 页用它实现「结果表高度可拖」）。
        // 不传就退回 CSS 里的默认值。
        const { result, tall, columnComments, maxHeight } = props
        const cols = result?.columns ?? []
        // 列集合变了（换表）就重置顺序、隐藏与拖拽状态
        const colSig = cols.join('\u0001')
        const [colOrder, setColOrder] = useState([])
        const [hiddenCols, setHiddenCols] = useState([])
        const [colMenu, setColMenu] = useState(null)
        /** 正在拖的列 + 松手会插到哪（用于画指示线） */
        const [dragName, setDragName] = useState('')
        const [dropHint, setDropHint] = useState(null)
        const [menuDrag, setMenuDrag] = useState('')
        const [menuHint, setMenuHint] = useState(null)
        /** 列宽：{列名: 像素}，按「当前列集合」存 localStorage；空对象 = 全自适应 */
        const [colWidths, setColWidths] = useState({})
        // 列宽按「当前列集合」持久化：同一张表/同一组列下次打开还是你的布局。
        // 布局坏了有列菜单右上角的「初始化列布局」兜底（会同时清掉这份缓存）。
        const colwKey = 'dsh-db-console.colw:' + cols.join('|').slice(0, 100)
        useEffect(() => {
          try {
            const raw = window.localStorage.getItem(colwKey)
            setColWidths(raw ? JSON.parse(raw) : {})
          } catch {
            setColWidths({})
          }
        }, [colSig])
        /** 拖列头右边缘改宽度；双击把手恢复该列自适应 */
        const startColResize = (name, event) => {
          event.preventDefault()
          event.stopPropagation()
          const th = event.currentTarget ? event.currentTarget.parentElement : null
          const startX = event.clientX
          const startW = th ? Math.round(th.getBoundingClientRect().width) : 120
          // 开拖前快照所有可见列的实际宽度，切 fixed 布局时才不会缺列宽
          let latest = { ...colWidths }
          if (th && th.parentElement) {
            const cells = Array.from(th.parentElement.children)
            visible.forEach((col, i) => {
              const cell = cells[i + 1]
              if (!latest[col] && cell) latest[col] = Math.round(cell.getBoundingClientRect().width)
            })
          }
          const move = (e) => {
            const w = Math.max(48, Math.min(900, Math.round(startW + (e.clientX - startX))))
            latest = { ...latest, [name]: w }
            setColWidths(latest)
          }
          const up = () => {
            window.removeEventListener('mousemove', move)
            window.removeEventListener('mouseup', up)
            try {
              window.localStorage.setItem(colwKey, JSON.stringify(latest))
            } catch {
              // localStorage 不可用就算了
            }
          }
          window.addEventListener('mousemove', move)
          window.addEventListener('mouseup', up)
        }
        const resetColWidth = (name) => {
          const next = { ...colWidths }
          delete next[name]
          setColWidths(next)
          try {
            window.localStorage.setItem(colwKey, JSON.stringify(next))
          } catch {
            // localStorage 不可用就算了
          }
        }
        /** 一键初始化列布局：列宽回自适应 + 列顺序还原 + 显示全部列 */
        const resetLayout = () => {
          setColWidths({})
          setColOrder(cols.slice())
          setHiddenCols([])
          // 连持久化的那份也清掉，否则下次打开这张表又会把旧布局读回来
          try {
            window.localStorage.removeItem(colwKey)
          } catch {
            // localStorage 不可用就算了
          }
          flash('已初始化列布局')
        }
        /** 单元格右键菜单：{x,y,colName,value,row} */
        const [cellMenu, setCellMenu] = useState(null)
        /** 复制后的轻提示（1 秒后自动消失）；定时器要清，否则连续复制时旧定时器会提前收掉新提示 */
        const [toast, setToast] = useState('')
        const toastTimer = useRef(0)
        const flash = (msg) => {
          setToast(msg)
          window.clearTimeout(toastTimer.current)
          toastTimer.current = window.setTimeout(() => setToast(''), 1200)
        }
        useEffect(() => () => window.clearTimeout(toastTimer.current), [])
        const copyAndClose = async (text, label) => {
          const ok = await copyText(text)
          setCellMenu(null)
          flash(ok ? '已复制' + label : '复制失败（剪贴板不可用）')
        }
        useEffect(() => {
          setColOrder(cols.slice())
          setHiddenCols([])
          setColMenu(null)
          setDragName('')
          setDropHint(null)
        }, [colSig])
        /** 菜单开着时按 Esc 关闭（关菜单的两条路：点遮罩 / Esc）。 */
        useEffect(() => {
          if (!colMenu) return undefined
          const onKey = (e) => {
            if (e.key === 'Escape') setColMenu(null)
          }
          window.addEventListener('keydown', onKey)
          return () => window.removeEventListener('keydown', onKey)
        }, [colMenu])
        if (!result || !result.columns) return null
        const comments = columnComments ?? []
        // 可见列：先按拖出来的顺序，再补上还没排进来的列
        const visible = []
        for (const c of colOrder) if (cols.includes(c) && !hiddenCols.includes(c)) visible.push(c)
        for (const c of cols) if (!visible.includes(c) && !hiddenCols.includes(c)) visible.push(c)
        const at = (name) => cols.indexOf(name)
        /** 手动列宽模式：table-layout:fixed 下每一列都必须有明确宽度，否则未指定的列会被挤成细条。 */
        // 只有「每一列都有明确宽度」才切 fixed 布局。
        // 老版本存过只带一列宽度的残数据，那种直接按自适应渲染，不会再被挤成细条。
        const hasManualWidth =
          visible.length > 0 && visible.every((n) => Number(colWidths[n]) > 0)
        const tableWidth = 34 + visible.reduce((sum, n) => sum + (Number(colWidths[n]) || 0), 0)

        const descOf = (name) => comments[at(name)] || null
        // 菜单里也按自定义顺序列，这样两处拖动是一致的
        const menuCols = colOrder.length === cols.length ? colOrder : cols

        /**
         * 把默认拖动影像换成透明小点。
         * 不换的话浏览器会把整个 th 的渲染结果当影像，看上去就像「整列数据在跟着滑动」。
         */
        const ghostImage = (e) => {
          const ghost = document.createElement('div')
          ghost.style.cssText = 'position:fixed;top:-100px;left:-100px;width:2px;height:2px;opacity:0;'
          document.body.appendChild(ghost)
          e.dataTransfer.setDragImage(ghost, 0, 0)
          setTimeout(() => ghost.remove(), 0)
        }
        const colSide = (e, el) => {
          const r = el.getBoundingClientRect()
          return e.clientX < r.left + r.width / 2 ? 'before' : 'after'
        }
        const rowSide = (e, el) => {
          const r = el.getBoundingClientRect()
          return e.clientY < r.top + r.height / 2 ? 'before' : 'after'
        }
        /** 把 from 插到 target 的指定一侧。 */
        const reorder = (from, target, side) => {
          if (!from || from === target) return
          const next = cols.filter((c) => c !== from)
          const pos = next.indexOf(target)
          if (pos < 0) return
          next.splice(side === 'after' ? pos + 1 : pos, 0, from)
          setColOrder(next)
        }
        const toggleColumn = (name) =>
          setHiddenCols((prev) => (prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name]))

        return h(
          ScrollBox,
          {
            className: 'dbc-tablewrap' + (tall ? ' tall' : ''),
            style: maxHeight ? { maxHeight: maxHeight, height: maxHeight } : undefined,
          },
          h(
            'table',
            // zebra：数据结果表用浅色斑马行（列结构 / 主键索引浮层不加这个类，保持深色）
            {
              className: 'dbc-table zebra',
              // 有手动列宽时切到 fixed 布局，列宽才真的生效；否则保持自适应
              style: hasManualWidth
                ? { tableLayout: 'fixed', width: tableWidth + 'px', minWidth: '100%' }
                : undefined,
            },
            h(
              'colgroup',
              null,
              h('col', { key: 'rowno', style: { width: '34px' } }),
              visible.map((n) =>
                h('col', { key: n, style: colWidths[n] ? { width: colWidths[n] + 'px' } : undefined }),
              ),
            ),
            h(
              'thead',
              null,
              h(
                'tr',
                null,
                h('th', { key: 'rowno', className: 'dbc-th-rowno' }, '#'),
                visible.map((name) =>
                  h(
                    'th',
                    {
                      key: name,
                      className:
                        'dbc-th-drag' +
                        (dragName === name ? ' dragging' : '') +
                        (dropHint && dropHint.col === name && dragName !== name ? ' drop-' + dropHint.side : ''),
                      title: descOf(name),
                      draggable: true,
                      onDragStart: (e) => {
                        setDragName(name)
                        e.dataTransfer.effectAllowed = 'move'
                        ghostImage(e)
                      },
                      onDragOver: (e) => {
                        e.preventDefault()
                        e.dataTransfer.dropEffect = 'move'
                        setDropHint({ col: name, side: colSide(e, e.currentTarget) })
                      },
                      onDrop: (e) => {
                        e.preventDefault()
                        const side = dropHint && dropHint.col === name ? dropHint.side : 'before'
                        reorder(dragName, name, side)
                        setDropHint(null)
                        setDragName('')
                      },
                      onDragEnd: () => {
                        setDragName('')
                        setDropHint(null)
                      },
                      onContextMenu: (e) => {
                        e.preventDefault()
                        setColMenu({ x: e.clientX, y: e.clientY })
                      },
                    },
                    name,
                    // 列宽拖拽把手（贴在列头右边缘；双击恢复自适应）
                    h('span', {
                      className: 'dbc-colresize',
                      title: '拖动调整列宽，双击恢复自适应',
                      draggable: false,
                      onDragStart: (e) => e.preventDefault(),
                      onMouseDown: (e) => startColResize(name, e),
                      onDoubleClick: (e) => {
                        e.stopPropagation()
                        resetColWidth(name)
                      },
                    }),
                  ),
                ),
              ),
            ),
            visible.length === 0
              ? null
              : h(
                  'tbody',
                  null,
                  result.rows.slice(0, 300).map((row, ri) =>
                    // 行号方便定位；NULL 用灰字标出来（与空串区分）
                    h(
                      'tr',
                      { key: ri },
                      h('td', { key: 'rowno', className: 'dbc-cell-rowno' }, String(ri + 1)),
                      visible.map((name) => {
                        const ci = at(name)
                        const value = row[ci]
                        const isNull = value === null || value === undefined
                        // NULL 不写字（只靠底色区分）；空串与 NULL 看悬浮提示。
                        const full = isNull ? '' : cellText(value)
                        // 大字段只渲染开头，避免一张表把面板拖死
                        const display = isNull ? '' : full.length > CELL_MAX_CHARS ? full.slice(0, CELL_MAX_CHARS) + '…' : full
                        // 列头悬浮给字段描述；单元格悬浮给这一格的完整值（被截断时靠它看全文）
                        return h('td', {
                          key: name,
                          title: isNull ? 'NULL' : full,
                          className: isNull ? 'dbc-cell-null' : null,
                          // 右键：复制这一格 / 整行 / 列名
                          onContextMenu: (e) => {
                            e.preventDefault()
                            e.stopPropagation()
                            setCellMenu({ x: e.clientX, y: e.clientY, colName: name, value: isNull ? '' : full, row })
                          },
                        }, display)
                      }),
                    ),
                  ),
                ),
          ),
          // 右键菜单：勾选显隐 + 拖动排序（顺序与表头一致）
          colMenu
            ? [
                h('div', { key: 'mask', className: 'dbc-colmenu-mask', onClick: () => setColMenu(null) }),
                h(
                  'div',
                  { key: 'menu', className: 'dbc-colmenu', style: { left: colMenu.x + 'px', top: colMenu.y + 'px' } },
                  h(
                    'div',
                    { className: 'dbc-colmenu-title' },
                    h('span', null, '显示列（' + visible.length + ' / ' + cols.length + '）'),
                    // 初始化布局：列宽回自适应、列顺序还原、显示全部列
                    h(
                      'button',
                      {
                        className: 'dbc-colmenu-reset',
                        title: '初始化列布局（列宽回自适应、顺序还原、显示全部列）',
                        'aria-label': '初始化列布局',
                        onClick: resetLayout,
                      },
                      h(
                        'svg',
                        { width: 17, height: 17, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
                        h('path', { d: 'M3 12a9 9 0 1 0 3-6.7' }),
                        h('path', { d: 'M3 4v5h5' }),
                      ),
                    ),
                  ),
                  menuCols.map((name) =>
                    h(
                      'div',
                      {
                        key: name,
                        className:
                          'dbc-colmenu-item' +
                          (menuDrag === name ? ' dragging' : '') +
                          (menuHint && menuHint.col === name && menuDrag !== name ? ' drop-' + menuHint.side : ''),
                        draggable: true,
                        onDragStart: (e) => {
                          setMenuDrag(name)
                          e.dataTransfer.effectAllowed = 'move'
                          ghostImage(e)
                        },
                        onDragOver: (e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          e.dataTransfer.dropEffect = 'move'
                          setMenuHint({ col: name, side: rowSide(e, e.currentTarget) })
                        },
                        onDrop: (e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          const side = menuHint && menuHint.col === name ? menuHint.side : 'before'
                          reorder(menuDrag, name, side)
                          setMenuHint(null)
                          setMenuDrag('')
                        },
                        onDragEnd: () => {
                          setMenuDrag('')
                          setMenuHint(null)
                        },
                      },
                      h('input', {
                        type: 'checkbox',
                        checked: !hiddenCols.includes(name),
                        onChange: () => toggleColumn(name),
                      }),
                      h('span', { className: 'dbc-objname' }, name),
                      // 字段描述跟在列名后面（没有注释就不占位）
                      descOf(name) ? h('span', { className: 'dbc-colmenu-desc', title: descOf(name) }, descOf(name)) : null,
                    ),
                  ),
                  h(
                    'div',
                    { className: 'dbc-colmenu-actions' },
                    // 三个按钮都不关菜单：方便连着点（比如全不选后逐个勾回来），
                    // 标题里的计数也会跟着实时变。关菜单靠点遮罩或按 Esc。
                    h(
                      'button',
                      { className: 'dbc-btn sm', onClick: () => setHiddenCols([]) },
                      '全选',
                    ),
                    h(
                      'button',
                      { className: 'dbc-btn sm', onClick: () => setHiddenCols(cols.slice()) },
                      '全不选',
                    ),
                    h(
                      'button',
                      { className: 'dbc-btn sm', onClick: () => setColOrder(cols.slice()) },
                      '复位顺序',
                    ),
                  ),
                ),
              ]
            : null,
          // 单元格右键菜单：复制这一格 / 整行 / 列名
          cellMenu
            ? [
                h('div', { key: 'cmask', className: 'dbc-colmenu-mask', onClick: () => setCellMenu(null) }),
                h(
                  'div',
                  {
                    key: 'cmenu',
                    className: 'dbc-cellmenu',
                    style: {
                      left: Math.min(cellMenu.x, Math.max(8, window.innerWidth - 200)) + 'px',
                      top: Math.min(cellMenu.y, Math.max(8, window.innerHeight - 140)) + 'px',
                    },
                  },
                  h('div', { className: 'dbc-cellmenu-title' }, cellMenu.colName),
                  h('button', { className: 'dbc-cellmenu-item', onClick: () => copyAndClose(cellMenu.value, '单元格') }, '复制单元格'),
                  h(
                    'button',
                    { className: 'dbc-cellmenu-item', onClick: () => copyAndClose(Array.isArray(cellMenu.row) ? cellMenu.row.map((v) => (v === null || v === undefined ? '' : String(v))).join('\t') : '', '整行（Tab 分隔）') },
                    '复制整行',
                  ),
                  h('button', { className: 'dbc-cellmenu-item', onClick: () => copyAndClose(cellMenu.colName, '列名') }, '复制列名'),
                ),
              ]
            : null,
          toast ? h('div', { className: 'dbc-cellmenu-toast' }, toast) : null,
        )
      }

      /**
       * 宿主当前是深色还是浅色。
       *
       * DSH 的主题不一定等于系统主题（设置里可以单独切），所以先读侧边栏容器的真实背景色：
       * 拿到不透明背景就按亮度判，拿不到（透明/渐变）再退回 prefers-color-scheme。
       */
      /** 宿主当前深/浅主题：按侧边栏真实背景亮度判，拿不到再退回系统偏好。 */
      function readHostTheme() {
        try {
          const probe = document.querySelector('[data-sidebar-right-session]') ?? document.body
          const bg = getComputedStyle(probe).backgroundColor
          const m = /rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?\)/.exec(bg)
          if (m) {
            const alpha = m[4] === undefined ? 1 : Number(m[4])
            if (alpha > 0.35) {
              const lum = (0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3])) / 255
              return lum < 0.5 ? 'dark' : 'light'
            }
          }
          return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
        } catch {
          return 'dark'
        }
      }

      function useHostTheme() {
        const [mode, setMode] = useState(readHostTheme)
        useEffect(() => {
          const sync = () => setMode(readHostTheme())
          const observer = new MutationObserver(sync)
          observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] })
          if (document.body) observer.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] })
          const media = window.matchMedia('(prefers-color-scheme: dark)')
          if (media.addEventListener) media.addEventListener('change', sync)
          return () => {
            observer.disconnect()
            if (media.removeEventListener) media.removeEventListener('change', sync)
          }
        }, [])
        return mode
      }

      function DbConsole(props) {
        const scope = props?.scope ?? {}
        const ctx = props?.ctx ?? null
        // 会话隔离：DSH 每个会话有独立的侧栏实例，界面状态按 sessionId 分开存
        const sessionId = String(
          props?.sessionId ?? props?.scope?.sessionId ?? props?.scope?.session?.id ?? '',
        )
        // 界面记忆开关由插件页的配置项维护（PluginConfigPage），这里只读一次决定存储键
        const [uiPrefs] = useState(readUiPrefs)
        // 关闭持久化时用每次挂载都不同的前缀：读不到历史值，也不会污染真实键
        const volatileId = useRef('v' + Math.random().toString(36).slice(2, 8))
        const SKEY = (name) =>
          uiPrefs.persist
            ? 'dsh-db-console.' + name + (uiPrefs.perSession && sessionId ? ':' + sessionId : '')
            : 'dsh-db-console.volatile.' + volatileId.current + '.' + name
        /** 跟随宿主主题（深/浅），CSS 挂在根节点上。 */
        const theme = useHostTheme()
        /** 当前工作区绝对路径：所有 host 调用都带上它。 */
        const workspace = scope.cwd || ''
        // 切会话会卸载整个面板组件 → 用 localStorage 记住当前页签，回来还是原样
        const [tab, setTab] = useState(() => {
          try {
            const saved = window.localStorage.getItem(SKEY('tab'))
            return saved === 'browse' || saved === 'sql' || saved === 'connections' ? saved : 'connections'
          } catch {
            return 'connections'
          }
        })
        const [status, setStatus] = useState(null)
        /** 驱动安装：按钮状态、结果提示（含失败日志末尾）、轮询定时器。 */
        const [installing, setInstalling] = useState(false)
        const [installNotice, setInstallNotice] = useState(null)
        const installTimerRef = useRef(null)
        const installAliveRef = useRef(true)
        const installBusyRef = useRef(false)
        const [connections, setConnections] = useState([])
        // 选中的连接本地记忆：下次打开直接用上次那条，不用重新选
        // 面板可用高度：用根节点实测，给 tab 内容一个确定高度，
        // 这样「数据预览 / 结果区」这类 flex:1 的区域才能真正吃到剩余空间。
        const rootRef = useRef(null)
        const bodyRef = useRef(null)
        const [bodyHeight, setBodyHeight] = useState(0)
        const [connId, setConnId] = useState(() => {
          try {
            return window.localStorage.getItem(SKEY('connId')) || ''
          } catch {
            return ''
          }
        })
        useEffect(() => {
          const root = rootRef.current
          const body = bodyRef.current
          if (!root || !body) return undefined
          const measure = () => {
            const rootRect = root.getBoundingClientRect()
            const bodyRect = body.getBoundingClientRect()
            const top = bodyRect.top - rootRect.top
            // root 自身高度可能因为外层 height 链断裂而变成"内容高度" ——
            // 这时 root.clientHeight 不可信，改按"宿主容器底边 / 窗口底边"取更可信的那个。
            // 只认窗口底边：上层容器的高度链不可靠（实测会返回内容高度），
            // 窗口底边是唯一稳定的参照。
            const bottom = window.innerHeight
            const avail = Math.max(260, Math.round(bottom - rootRect.top - 16))
            setBodyHeight(Math.max(220, avail - top))
          }
          measure()
          let ro = null
          try {
            ro = new ResizeObserver(measure)
            ro.observe(root)
          } catch {
            // 没有 ResizeObserver 就只测一次
          }
          return () => {
            if (ro) ro.disconnect()
          }
        }, [tab, status, installNotice])

        // 连接列表加载后校正一次：记住的连接可能已经被删了
        useEffect(() => {
          if (connId === '' || connections.length === 0) return
          if (!connections.some((c) => c.id === connId)) setConnId('')
        }, [connections, connId])
        useEffect(() => {
          try {
            if (connId === '') window.localStorage.removeItem(SKEY('connId'))
            else window.localStorage.setItem(SKEY('connId'), connId)
          } catch {
            // localStorage 不可用就算了
          }
        }, [connId])
        /** 选中的分组：新建连接/分组时落到它下面。空串表示未选中（落在顶层）。 */
        const [selectedGroup, setSelectedGroup] = useState('')
        const [checks, setChecks] = useState({})
        const [sql, setSql] = useState('')
        const [result, setResult] = useState(null)
        const [error, setError] = useState('')
        /** 原始（未精简）报错：error 显示压缩后的一句，完整版折叠在这里 */
        const [errorRaw, setErrorRaw] = useState('')
        const [notice, setNotice] = useState('')
        const [busy, setBusy] = useState(false)
        const [pending, setPending] = useState(null)
        // 连接目录：分组树（可嵌套、可拖动），每个连接一个独立脚本
        const [tree, setTree] = useState(null)
        const [collapsed, setCollapsed] = useState(() => {
          try {
            return JSON.parse(window.localStorage.getItem('dsh-db-console.collapsed') || '{}') || {}
          } catch {
            return {}
          }
        })
        const [editing, setEditing] = useState(null)
        /** 切会话会卸载整个面板：上次打开的表单要重开（连接存在才重开，否则退回列表） */
        const pendingEditing = useRef()
        if (pendingEditing.current === undefined) {
          // 只在首帧读一次；useRef 的初值表达式每帧都会执行，别把 localStorage 读取留在那里
          try {
            const raw = window.localStorage.getItem(SKEY('editing'))
            const data = raw ? JSON.parse(raw) : null
            pendingEditing.current =
              data && typeof data === 'object'
                ? { connId: typeof data.connId === 'string' && data.connId !== '' ? data.connId : null, groupId: data.groupId ?? '' }
                : null
          } catch {
            pendingEditing.current = null
          }
        }
        useEffect(() => {
          try {
            if (!editing) window.localStorage.removeItem(SKEY('editing'))
            else
              window.localStorage.setItem(
                SKEY('editing'),
                JSON.stringify({ connId: editing.conn?.id ?? null, groupId: editing.groupId ?? '' }),
              )
          } catch {
            // localStorage 不可用就算了
          }
        }, [editing])
        useEffect(() => {
          const want = pendingEditing.current
          if (!want) return
          if (want.connId) {
            if (connections.length === 0) return
            const conn = connections.find((c) => c.id === want.connId)
            pendingEditing.current = null
            if (conn) setEditing({ conn, groupId: '' })
          } else {
            pendingEditing.current = null
            setEditing({ conn: null, groupId: want.groupId ?? '' })
          }
        }, [connections])
        const [saveBusy, setSaveBusy] = useState(false)
        const [drag, setDrag] = useState(null)
        /** 拖动落点：rowRef 画线的行（'g:<id>' / 'c:<id>' / 'conn'）、pos 上或下、groupId 归属、before 插到谁前面。 */
        const [dropAt, setDropAt] = useState(null)
        const dragRef = useRef(null)
        /** 分组 id → 父分组 id（''=顶层）；渲染时顺手记下，插入线计算要用。 */
        const groupParentRefs = useRef({})
        // 分组新建/改名的内联输入条（不用 window.prompt：侧边栏里可能被拦）
        const [groupEdit, setGroupEdit] = useState(null)
        // 危险操作的面板内确认条（不用 window.confirm：同样可能被拦）
        const [confirm, setConfirm] = useState(null)

        /**
         * 需要用户确认的危险操作，走面板内的确认条。
         * 不用 window.confirm —— 侧边栏 WebView 里可能被拦掉，点了会像「没反应」。
         */
        const askConfirm = useCallback((options) => {
          setConfirm({ ...options, busy: false })
        }, [])

        const cancelConfirm = useCallback(() => setConfirm(null), [])

        const submitConfirm = useCallback(async () => {
          const pending = confirm
          if (!pending) return
          setConfirm({ ...pending, busy: true })
          try {
            await pending.run()
          } finally {
            setConfirm(null)
          }
        }, [confirm])

        const submitConfirmExtra = useCallback(async () => {
          const pending = confirm
          if (!pending || typeof pending.extraRun !== 'function') return
          setConfirm({ ...pending, busy: true })
          try {
            await pending.extraRun()
          } finally {
            setConfirm(null)
          }
        }, [confirm])
        // 数据浏览
        const [tables, setTables] = useState([])
        const [filter, setFilter] = useState('')
        const [activeTable, setActiveTable] = useState('')
        const [columns, setColumns] = useState([])
        /** 表清单右键菜单与「主键 / 索引」浮层。 */
        const [objMenu, setObjMenu] = useState(null)
        const [keyPanel, setKeyPanel] = useState(null)
        const [preview, setPreview] = useState(null)
        const [browseBusy, setBrowseBusy] = useState(false)
        /** 浏览用到的 schema（owner）与预览参数。 */
        const [schemas, setSchemas] = useState([])
        const [owner, setOwner] = useState('')
        const [rowLimit, setRowLimit] = useState(50)
        /** 预览页码（从 1 开始）；换表 / 改排序 / 改行数都会回到第 1 页。 */
        const [page, setPage] = useState(1)
        /**
         * 数据浏览上区（表列表 + 表结构）的高度，可拖动分隔条调整。
         * 存 localStorage，刷新后保持；双击分隔条回到默认值。
         */
        const BROWSE_TOP_DEFAULT = 300
        const [topHeight, setTopHeight] = useState(() => {
          try {
            const v = Number(window.localStorage.getItem(SKEY('browseTop')) || '0')
            return v >= 120 && v <= 900 ? v : BROWSE_TOP_DEFAULT
          } catch {
            return BROWSE_TOP_DEFAULT
          }
        })
        const topHeightRef = useRef(topHeight)
        topHeightRef.current = topHeight
        /** 上区里「表列表」这一栏的宽度（右边是表结构），可拖竖分隔条调整。 */
        const BROWSE_LEFT_DEFAULT = 260
        const [leftWidth, setLeftWidth] = useState(() => {
          try {
            const v = Number(window.localStorage.getItem(SKEY('browseLeft')) || '0')
            return v >= 140 && v <= 720 ? v : BROWSE_LEFT_DEFAULT
          } catch {
            return BROWSE_LEFT_DEFAULT
          }
        })
        const leftWidthRef = useRef(leftWidth)
        leftWidthRef.current = leftWidth
        /**
         * 拖拽时直接改这几个 DOM 的尺寸，**不走 React 状态**。
         * 否则每次 mousemove 都会重渲染整页（表树有几百个节点），拖起来会一闪一闪。
         */
        const treeBoxRef = useRef(null)
        const topBoxRef = useRef(null)
        const editorBoxRef = useRef(null)

        /**
         * 通用拖拽：拖动期间只改 DOM 尺寸（rAF 节流），松手才写回 React 状态与 localStorage。
         * axis 决定按横还是按纵拖。
         */
        const dragSize = (event, options) => {
          event.preventDefault()
          const { boxRef, read, min, max, axis, onDone, onLive, invert } = options
          const startPos = axis === 'x' ? event.clientX : event.clientY
          const startSize = read()
          let raf = 0
          let next = startSize
          const apply = () => {
            raf = 0
            const box = boxRef.current
            // 先写 inline 保证拖动时**立刻**跟手（不等 React 重渲染）
            if (box) {
              if (axis === 'x') {
                // 两个都写：有的栏用 width，有的用 flex:0 0 Npx；只写 flexBasis 时 width 会把拖动盖掉
                box.style.width = next + 'px'
                box.style.flexBasis = next + 'px'
              } else box.style.height = next + 'px'
            }
            // 再把值同步进 state。只靠 inline 是不够的：inline 会在松手后被清掉、
            // 而 React 的 style diff 在「新值 === 旧值时」不会重设 —— 表现成拖动"失效"。
            if (onLive) onLive(next)
          }
          const onMove = (ev) => {
            const pos = axis === 'x' ? ev.clientX : ev.clientY
            // invert：拖动条在**被调元素的上方**时要反向 ——
            // 鼠标往上移（pos 变小）应该让下面的元素变高，否则手感是反的。
            const delta = invert ? startPos - pos : pos - startPos
            next = Math.min(max, Math.max(min, startSize + delta))
            if (raf === 0) raf = window.requestAnimationFrame(apply)
          }
          const onUp = () => {
            window.removeEventListener('mousemove', onMove)
            window.removeEventListener('mouseup', onUp)
            if (raf !== 0) window.cancelAnimationFrame(raf)
            document.body.style.userSelect = ''
            // **不清 inline 尺寸**：交给 React 用新 state 覆盖。
            // 原来先清空再 setState —— 如果新值和旧值相同（拖回原位），React 的 style diff
            // 认为没变化、不会重设，inline 就永久是空的，高度塌掉、拖动看起来"失效"。
            // 需要恢复默认的地方（双击）自己清 inline 即可。
            onDone(next)
          }
          // 拖拽时别把界面文字选中（选中蓝底也会让画面抖）
          document.body.style.userSelect = 'none'
          window.addEventListener('mousemove', onMove)
          window.addEventListener('mouseup', onUp)
        }
        /** 筛选 / 排序构造器的条件（没填完的行会被忽略）。 */
        const [filters, setFilters] = useState([])
        const [orders, setOrders] = useState([])
        const [showBuilder, setShowBuilder] = useState(false)
        /** 表结构默认收起：数据预览才是主角，元数据按需展开。 */
        const [showSchema, setShowSchema] = useState(false)
        const sqlRef = useRef(sql)
        sqlRef.current = sql

        const current = connections.find((c) => c.id === connId)
        const attach = current ? current.id : ''
        /** 当前连接的方言；http / 未知库种为 null（数据浏览不可用）。 */
        const dialect = dialectFor(current?.driver)
        const attachRef = useRef('')
        attachRef.current = attach
        /**
         * 表清单 / schema 已经按哪个连接装载完。
         * 记忆写入前必须对得上：切连接的那次提交里，memo 依赖先变化、状态还没清，
         * 不设闸就会把上一个连接的 owner / 表名写进新连接的键。
         */
        const memoAttachRef = useRef('')
        // 换连接瞬间就把数据浏览的上一份结果清空：
        // 否则「读取中…」的那几秒里，左边还是旧库的表、右边还是旧表的结构，很容易看岔。
        useEffect(() => {
          memoAttachRef.current = ''
          setTables([])
          setActiveTable('')
          setColumns([])
          setPreview(null)
          setSchemas([])
          setOwner('')
          setKeyPanel(null)
          setObjMenu(null)
        }, [attach])

        /** 折叠状态持久化（重开面板保持原样）。 */
        const toggleCollapse = useCallback((groupId) => {
          setCollapsed((prev) => {
            const next = { ...prev, [groupId]: !prev[groupId] }
            try {
              window.localStorage.setItem('dsh-db-console.collapsed', JSON.stringify(next))
            } catch {
              // 隐私模式下不可用，仅本次会话生效
            }
            return next
          })
        }, [])

        const refresh = useCallback(async () => {
          try {
            const [statusRes, connRes, treeRes] = await Promise.all([
              callApi('/status', undefined, workspace),
              callApi('/connections', undefined, workspace),
              callApi('/tree', undefined, workspace),
            ])
              if (statusRes.ok) {
                setStatus(statusRes)
                if (typeof statusRes.writePolicy === 'string') setWritePolicy(statusRes.writePolicy)
                if (typeof statusRes.lockTimeoutSeconds === 'number') setLockTimeout(statusRes.lockTimeoutSeconds)
                if (typeof statusRes.oracleClient === 'string') setOracleClient(statusRes.oracleClient)
                if (typeof statusRes.keepAliveEnabled === 'boolean') setKeepAlive(statusRes.keepAliveEnabled)
              }
            try {
              const keepRes = await callApi('/keepalive', undefined, workspace)
              if (keepRes.ok) setKeepAliveOverrides(keepRes.overrides ?? {})
            } catch {
              // 覆盖层读不到就按默认（跟随自动）
            }
            if (treeRes.ok) setTree(treeRes)
            if (connRes.ok) {
              setConnections(connRes.connections)
              // **不自动选第一个连接**：数据浏览 / SQL 控制台初始化时留空，
              // 等你显式选一个再加载。两个页签共享同一个 connId，所以数据浏览里选了，
              // SQL 控制台切过去就是那个数据源。
              setConnId((prev) => (prev && connRes.connections.some((c) => c.id === prev) ? prev : ''))
            } else {
              setError(connRes.error ?? '读取连接列表失败')
            }
          } catch (e) {
            setError('插件 host 半区不可达：' + (e instanceof Error ? e.message : String(e)))
          }
        }, [workspace])

        useEffect(() => {
          refresh()
        }, [refresh])

        /** 卸载时清掉轮询定时器：离开面板后不能再继续请求。 */
        useEffect(() => {
          installAliveRef.current = true
          return () => {
            installAliveRef.current = false
            if (installTimerRef.current !== null) {
              window.clearTimeout(installTimerRef.current)
              installTimerRef.current = null
            }
          }
        }, [])

        const stopInstallTimer = useCallback(() => {
          if (installTimerRef.current !== null) {
            window.clearTimeout(installTimerRef.current)
            installTimerRef.current = null
          }
        }, [])

        /** 轮询后台驱动安装状态：手动安装与宿主自动安装共用，每 1.5 秒一次，最多 200 次。 */
        const pollInstall = useCallback(async () => {
          if (installBusyRef.current) return
          installBusyRef.current = true
          stopInstallTimer()
          setInstalling(true)
          setInstallNotice(null)
          const fail = (text, tail) => {
            installBusyRef.current = false
            if (!installAliveRef.current) return
            setInstalling(false)
            setInstallNotice(tail === undefined ? { kind: 'error', text } : { kind: 'error', text, tail })
          }
          let attempts = 0
          const poll = async () => {
            installTimerRef.current = null
            if (!installAliveRef.current) return
            attempts += 1
            try {
              const st = await callApi('/install-status', undefined, workspace)
              if (!installAliveRef.current) return
              if (!st || !st.ok) {
                fail((st && st.error) || '读取安装状态失败')
                return
              }
              if (st.running) {
                if (attempts >= 200) {
                  fail('驱动安装仍在进行，请稍后刷新查看。')
                  return
                }
                installTimerRef.current = window.setTimeout(poll, 1500)
                return
              }
              if (st.exitCode === 0) {
                await refresh()
                if (!installAliveRef.current) return
                installBusyRef.current = false
                setInstalling(false)
                setInstallNotice({ kind: 'ok', text: '驱动安装完成，已重新检测。' })
              } else {
                const code = st.exitCode === null || st.exitCode === undefined ? '未知' : st.exitCode
                fail('驱动安装失败（退出码 ' + code + '），详见日志。', String(st.tail ?? '').slice(-800))
              }
            } catch (e) {
              fail(e instanceof Error ? e.message : String(e))
            }
          }
          installTimerRef.current = window.setTimeout(poll, 1500)
        }, [refresh, workspace, stopInstallTimer])

        /** 顶部提示条与设置里的「安装驱动」共用：启动后台任务后交给 pollInstall 轮询。 */
        const installDrivers = useCallback(async () => {
          if (installBusyRef.current) return
          installBusyRef.current = true
          stopInstallTimer()
          setInstalling(true)
          setInstallNotice(null)
          try {
            const res = await callApi('/install-drivers', {}, workspace)
            if (!installAliveRef.current) return
            if (!res || !res.ok) {
              installBusyRef.current = false
              setInstalling(false)
              setInstallNotice({ kind: 'error', text: (res && res.error) || '启动驱动安装失败' })
              return
            }
            installBusyRef.current = false
            await pollInstall()
          } catch (e) {
            installBusyRef.current = false
            if (!installAliveRef.current) return
            setInstalling(false)
            setInstallNotice({ kind: 'error', text: e instanceof Error ? e.message : String(e) })
          }
        }, [refresh, workspace, stopInstallTimer, pollInstall])

        /** 宿主首次连接时自动装驱动：/status 报 driversInstalling 就接管轮询。 */
        const autoInstallSeenRef = useRef(false)
        useEffect(() => {
          if (!status) return
          if (status.driversInstalling !== true) {
            autoInstallSeenRef.current = false
            return
          }
          if (autoInstallSeenRef.current || installBusyRef.current) return
          autoInstallSeenRef.current = true
          pollInstall()
        }, [status, pollInstall])

        /** 分组树操作统一入口：改完拿服务端返回的新树。 */
        const treeAction = useCallback(
          async (action, payload) => {
            setError('')
            try {
              const res = await callApi('/tree', { action, ...(payload ?? {}) }, workspace)
              if (!res.ok) {
                setError(res.error ?? '目录操作失败')
                return null
              }
              setTree(res)
              return res
            } catch (e) {
              setError(e instanceof Error ? e.message : String(e))
              return null
            }
          },
          [workspace],
        )

        const query = useCallback((id, statement) => callApi('/execute', { id, sql: statement }, workspace), [workspace])

        const [sqlError, setSqlError] = useState(null)
        /**
         * SQL 控制台**自己的**权限模式：你手写 SQL 的权限，只有 ro / rw 两档。
         *
         * 与连接管理里那个模式是两回事 —— 那个是**给 AI 的**（模型工具调用受它管，有 confirm
         * 那一档走对话框审批）。这里只影响你自己在控制台里的写操作，且**不影响**连接的模式。
         * **默认只读**：每次换连接都重置回只读，要写必须自己点一下切成可写。
         */
        const [sqlMode, setSqlMode] = useState('ro')
        /** SQL 编辑器高度：拖分隔条调整，存 localStorage（结果区吃剩余空间） */
        const [editorHeight, setEditorHeight] = useState(() => {
          try {
            const saved = Number(window.localStorage.getItem(SKEY('editorHeight')))
            return saved >= 120 && saved <= 640 ? saved : 220
          } catch {
            return 220
          }
        })
        /** 左侧窗口列表宽度：默认 168px，可拖（存 localStorage），把宽度让给右边编辑器 */
        const [docsWidth, setDocsWidth] = useState(() => {
          try {
            const saved = Number(window.localStorage.getItem(SKEY('docsWidth')))
            return saved >= 120 && saved <= 420 ? saved : 168
          } catch {
            return 168
          }
        })
        const docsBoxRef = useRef(null)
        const startDocsResize = (event) => {
          // 上限按容器实际宽度算：右侧编辑器至少留 220px（+8px 分隔条），窄面板下不挤没
          const box = docsBoxRef.current
          const parent = box && box.parentElement ? box.parentElement : null
          const parentW = parent ? parent.getBoundingClientRect().width : 600
          const maxW = Math.max(160, Math.round(parentW) - 228)
          return dragSize(event, {
            boxRef: docsBoxRef,
            read: () => docsWidth,
            min: 120,
            max: maxW,
            axis: 'x',
            onLive: (w) => setDocsWidth(w),
            onDone: (w) => {
              setDocsWidth(w)
              try {
                window.localStorage.setItem(SKEY('docsWidth'), String(w))
              } catch {
                // localStorage 不可用就算了
              }
            },
          })
        }
        const startEditorResize = (event) =>
          dragSize(event, {
            boxRef: editorBoxRef,
            read: () => editorHeight,
            min: 120,
            max: 640,
            axis: 'y',
            onLive: (h) => setEditorHeight(h),
            onDone: (h) => {
              setEditorHeight(h)
              try {
                window.localStorage.setItem(SKEY('editorHeight'), String(h))
              } catch {
                // localStorage 不可用就算了
              }
            },
          })
        /** 插件级写入总闸（read / confirm / write），来自 /status，改完立刻写回 settings。 */
        const [writePolicy, setWritePolicy] = useState('write')
        /** 锁等待超时（秒）：0 = 不设；改完立刻写 settings.json（所有连接共用）。 */
        const [lockTimeout, setLockTimeout] = useState(5)
        /** 插件级 Oracle Instant Client 默认路径；留空 = 自动检测/复用已用过的 client。 */
        const [oracleClient, setOracleClient] = useState('')
        /** 常驻 worker 总开关：开启后按热点自动复用连接（只读查询）。 */
        const [keepAlive, setKeepAlive] = useState(false)
        /** 连接级 worker 覆盖：{ [connId]: 'always' | 'never' }，空 = 跟随自动。 */
        const [keepAliveOverrides, setKeepAliveOverrides] = useState({})
        const changeWritePolicy = useCallback(
          async (next) => {
            const prev = writePolicy
            setWritePolicy(next)
            try {
              const res = await callApi('/settings', { writePolicy: next }, workspace)
              if (res && res.ok && res.settings) {
                setWritePolicy(res.settings.writePolicy ?? next)
              } else {
                // 没写成功就把 UI 退回去，避免「看着已切、实际没切」
                setWritePolicy(prev)
                setError((res && res.error) || '全局权限切换失败')
              }
            } catch (e) {
              setWritePolicy(prev)
              setError(e instanceof Error ? e.message : String(e))
            }
          },
          // 依赖 writePolicy：失败回退要用到「切换前的值」，否则闭包里拿到的是初始值
          [workspace, writePolicy],
        )
        useEffect(() => {
          setSqlMode('ro')
        }, [attach])
        /** 点一下 ro ↔ rw 循环（SQL 控制台只有这两档）。 */
        const toggleSqlMode = () => setSqlMode(sqlMode === 'ro' ? 'rw' : 'ro')
        /**
         * SQL 结果的前端分页。
         * 这里**不重写你的 SQL** —— 只把已经取回来的 rows 切片显示，所以对任何语句都成立。
         */
        const [resultPage, setResultPage] = useState(1)
        const [resultPageSize, setResultPageSize] = useState(50)
        /** 编辑器里是否有选中：有就只执行选中那段，按钮文字也跟着变。 */
        const [hasSelection, setHasSelection] = useState(false)
        /** 当前页之后还有没有数据（多取一行判断出来的）。 */
        /**
         * 一次从库里取多少行。
         * 翻页优先在**已经取回的范围内**切，不动数据库 —— 只有翻过这一段的末尾
         * 才再去取下一段（「加载更多」）。这样点上一页/下一页不会每次都查库。
         */
        const FETCH_CHUNK = 500
        /** 已取回的行 + 是否已经到底。 */
        const [rowCache, setRowCache] = useState({ rows: [], done: true })
        /**
         * 一次执行多条语句时，每条结果各留一份（结果区顶部出「结果 1 / 结果 2 …」标签）。
         * 单语句执行时这里是空数组，结果仍走上面的 result + rowCache。
         */
        const [batchResults, setBatchResults] = useState([])
        const [activeBatch, setActiveBatch] = useState(0)

        // ── SQL 控制台多窗口 ──────────────────────────────────────────────
        /**
         * 每个窗口 = 一份「文档快照」：连接 / SQL 文本 / 结果 / 分页 / 权限。
         * 切换窗口时把当前编辑区**存回**当前文档，再从目标文档**恢复** ——
         * 这样不用把整页 state 改成数组，改动面小、也不容易出错。
         */
        const newSqlDoc = (connId, sqlText) => ({
          id: 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
          connId: connId ?? '',
          sql: sqlText ?? '',
          result: null,
          rows: [],
          done: true,
          page: 1,
          mode: 'ro',
          error: '',
          notice: '',
          batch: [],
          activeBatch: 0,
        })
        const SQL_DOCS_KEY = SKEY('sqlDocs')
        /** 从 localStorage 恢复窗口列表（只存 id/连接/SQL 文本，结果不存）。 */
        const loadSavedDocs = () => {
          try {
            const raw = window.localStorage.getItem(SQL_DOCS_KEY)
            const arr = raw ? JSON.parse(raw) : null
            if (Array.isArray(arr) && arr.length > 0) {
              return arr.map((d) =>
                Object.assign(newSqlDoc(d && d.connId ? d.connId : '', d && typeof d.sql === 'string' ? d.sql : ''), {
                  id: d && typeof d.id === 'string' && d.id ? d.id : 'd' + Math.random().toString(36).slice(2, 8),
                }),
              )
            }
          } catch {
            // 解析失败就当没有
          }
          return [newSqlDoc('')]
        }
        const [sqlDocs, setSqlDocs] = useState(loadSavedDocs)
        const [activeDoc, setActiveDoc] = useState(() => {
          try {
            const n = Number(window.localStorage.getItem(SKEY('activeDoc')))
            return Number.isFinite(n) && n > 0 ? n : 0
          } catch {
            return 0
          }
        })
        // 记忆的窗口序号可能超出范围（窗口被删过）→ 归零
        useEffect(() => {
          if (activeDoc >= sqlDocs.length) setActiveDoc(0)
        }, [activeDoc, sqlDocs.length])

        // 挂载时把恢复出来的窗口 SQL 放回编辑区（初次渲染 sql 还是空的）
        useEffect(() => {
          const doc = sqlDocs[Math.min(activeDoc, sqlDocs.length - 1)]
          if (doc && doc.sql) setSql(doc.sql)
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }, [])
        // 窗口内容 / 当前窗口 / 当前页签：全部持久化（卸载重挂后能恢复）
        useEffect(() => {
          const timer = window.setTimeout(() => {
            try {
              window.localStorage.setItem(
                SQL_DOCS_KEY,
                JSON.stringify(sqlDocs.map((d) => ({ id: d.id, connId: d.connId, sql: d.sql }))),
              )
              window.localStorage.setItem(SKEY('activeDoc'), String(activeDoc))
              window.localStorage.setItem(SKEY('tab'), tab)
            } catch {
              // 存不下就算了
            }
          }, 250)
          return () => window.clearTimeout(timer)
        }, [sqlDocs, activeDoc, tab])

        /** 当前编辑区 → 文档快照（切换 / 新建前调用）。 */
        const snapshotDoc = () => ({
          connId: attach,
          sql,
          result,
          rows: rowCache.rows,
          done: rowCache.done,
          page: resultPage,
          mode: sqlMode,
          error,
          notice,
          batch: batchResults,
          activeBatch,
        })

        /** 把当前编辑区写回第 activeDoc 个文档（同步算出新数组，避免 setState 排队覆盖）。 */
        const docsWithActiveSaved = (list) => list.map((d, i) => (i === activeDoc ? { ...d, ...snapshotDoc() } : d))

        /** 切到第 index 个窗口：先存当前，再恢复目标。 */
        const switchDoc = (index) => {
          if (index === activeDoc) return
          const target = sqlDocs[index]
          if (!target) return
          setSqlDocs(docsWithActiveSaved(sqlDocs))
          setActiveDoc(index)
          setConnId(target.connId ?? '')
          setSql(target.sql ?? '')
          setResult(target.result ?? null)
          setRowCache({ rows: target.rows ?? [], done: target.done ?? true })
          setBatchResults(target.batch ?? [])
          setActiveBatch(target.activeBatch ?? 0)
          setResultPage(target.page ?? 1)
          setSqlMode(target.mode ?? 'ro')
          setError(target.error ?? '')
          setNotice(target.notice ?? '')
          setSqlError(null)
          closeSuggest()
        }

        /**
         * 当前窗口换了数据源 → 立刻记进这个窗口自己的文档。
         *
         * 原来只在「切换窗口」时才保存，所以在当前窗口换了连接后，左侧列表看不出变化、
         * 关掉窗口再点回来还可能恢复成旧连接。现在改连接就同步，各窗口的数据源一目了然。
         */
        useEffect(() => {
          setSqlDocs((prev) => {
            const cur = prev[activeDoc]
            if (!cur || cur.connId === attach) return prev
            return prev.map((d, i) => (i === activeDoc ? { ...d, connId: attach } : d))
          })
          // 只跟随连接 / 当前窗口变化
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }, [attach, activeDoc])

        /** 新建窗口（Alt+N）：继承当前连接，SQL 与结果都清空。 */
        const addDoc = () => {
          const next = [...docsWithActiveSaved(sqlDocs), newSqlDoc(attach, '')]
          setSqlDocs(next)
          setActiveDoc(next.length - 1)
          setSql('')
          setResult(null)
          setRowCache({ rows: [], done: true })
          setBatchResults([])
          setActiveBatch(0)
          setResultPage(1)
          setError('')
          setNotice('')
          setSqlError(null)
          closeSuggest()
        }

        /**
         * 关闭窗口（至少留一个）。
         */
        const closeDoc = (index) => {
          if (sqlDocs.length <= 1) return
          const base = docsWithActiveSaved(sqlDocs)
          const next = base.filter((_, i) => i !== index)
          setSqlDocs(next)
          // 关的是当前窗口 → 落到前一个（或第一个）
          if (index === activeDoc) {
            const fallback = Math.max(0, Math.min(index, next.length - 1))
            setActiveDoc(fallback)
            const t = next[fallback]
            setConnId(t.connId ?? '')
            setSql(t.sql ?? '')
            setResult(t.result ?? null)
            setRowCache({ rows: t.rows ?? [], done: t.done ?? true })
            setBatchResults(t.batch ?? [])
            setActiveBatch(t.activeBatch ?? 0)
            setResultPage(t.page ?? 1)
            setSqlMode(t.mode ?? 'ro')
            setError(t.error ?? '')
            setNotice(t.notice ?? '')
          } else if (index < activeDoc) {
            setActiveDoc((prev) => prev - 1)
          }
        }

        /** Alt+N 新建 SQL 窗口（PL/SQL Developer 也是这个键）。 */
        useEffect(() => {
          const onKey = (event) => {
            if (event.altKey && event.key.toLowerCase() === 'n') {
              event.preventDefault()
              addDoc()
            }
          }
          window.addEventListener('keydown', onKey)
          return () => window.removeEventListener('keydown', onKey)
          // addDoc 每次渲染新建，放进依赖会频繁重挂监听；它读的 sqlDocs 由依赖保证是最新
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }, [sqlDocs, activeDoc])

        /**
         * 把用户的查询包成「只要某一段行」的形式，让数据库别把整表拉回来。
         *
         * - 只对读语句动手（select / with）；DML、DDL 原样执行。
         * - 用**外层包裹**而不是改后缀：对 WITH、UNION、子查询、你自己的 ORDER BY 都成立。
         */
        const buildPagedSql = (statement, offset, limit) => {
          const text = String(statement ?? '')
            .trim()
            .replace(/;\s*$/, '')
          if (!/^\s*(select|with)\b/i.test(text)) return null
          const d = dialectForConn(current)
          if (!d) return null
          return { sql: d.page(text, offset, limit, true), limit }
        }

        const run = useCallback(
          async (challengeId, opts) => {
            // 有选中就只跑选中的那段（PL/SQL Developer 的行为），没选中才跑全部
            const box = boxRef.current
            const picked = box && box.selectionStart !== box.selectionEnd ? box.value.slice(box.selectionStart, box.selectionEnd) : ''
            const usePick = picked.trim() !== ''
            const statement = usePick ? picked : sqlRef.current
            if (statement.trim() === '') return setError('请先写一条 SQL')
            if (!attach) return setError('请先选一个连接')
            const append = opts?.append === true
            // 已经取到哪了：追加时从缓存末尾接着取，否则从头开始
            const offset = append ? rowCache.rows.length : 0
            // 读语句就只取这一段（分页下推）；别的语句原样送过去
            // 多条普通语句：拆开逐条执行（见 splitSqlStatements 的注释）。
            // PL/SQL 匿名块不拆，退回原来的「整段执行」。
            const pieces = splitSqlStatements(statement)
            const multi =
              pieces.length > 1 && pieces.every((item) => !/^\s*(?:BEGIN|DECLARE)\b/i.test(item.text))
            const chunk = multi ? null : buildPagedSql(statement, offset, FETCH_CHUNK + 1)
            // 单语句走原来的单结果路径：把上一次多语句留下的标签清掉
            if (!multi) {
              setBatchResults([])
              setActiveBatch(0)
            }
            setBusy(true)
            setError('')
            setNotice('')
            try {
              if (multi) {
                // 逐条跑：某条失败就停在这条，红线画到它身上
                const done = []
                for (let index = 0; index < pieces.length; index += 1) {
                  const one = pieces[index]
                  const res = await callApi(
                    '/execute',
                    { id: attach, sql: one.text, challengeId, mode: sqlMode },
                    workspace,
                  )
                  if (!res.ok) {
                    setPending(null)
                    const message = res.error ?? res.code ?? '执行失败'
                    setError('第 ' + (index + 1) + ' 条：' + condenseSqlError(message))
                    setErrorRaw(message)
                    const parsed = parseSqlError(message)
                    const hit = parsed.word === '' ? null : findWordRange(one.text, parsed.word)
                    // 高亮层认的是整段编辑器的偏移，所以要加上这条语句的起点
                    const range = hit === null ? null : { start: one.start + hit.start, end: one.start + hit.end }
                    setSqlError(range === null ? null : { word: parsed.word, range, code: parsed.code, message })
                    setNotice(done.length === 0 ? '' : '前 ' + done.length + ' 条已执行：' + summaryOfResults(done))
                    return
                  }
                  done.push(res)
                }
                // 每条结果都留着：结果区顶部出「结果 1 / 结果 2 …」标签，点着看
                const items = done.map((res, index) => ({ sql: pieces[index].text, result: res }))
                setBatchResults(items)
                // 默认停在最后一条有列的结果（和单结果时的直觉一致）
                const lastWithColumns = items.reduce((hit, item, index) => (item.result.columns ? index : hit), -1)
                setActiveBatch(lastWithColumns === -1 ? 0 : lastWithColumns)
                setResult(null)
                setRowCache({ rows: [], done: true })
                setResultPage(1)
                setPending(null)
                setSqlError(null)
                setNotice(pieces.length + ' 条语句执行完成 · ' + summaryOfResults(done))
                return
              }
              // mode 传的是**控制台自己的**权限（ro / rw），与连接管理里给 AI 的那个无关
              const res = await callApi(
                '/execute',
                { id: attach, sql: chunk ? chunk.sql : statement, challengeId, mode: sqlMode },
                workspace,
              )
              if (res.ok) {
                setPending(null)
                setSqlError(null)
                if (res.columns) {
                  // 多取的那一行只用于判断「还有没有更多」，不显示
                  const fetched = chunk ? res.rows.slice(0, FETCH_CHUNK) : res.rows
                  const done = chunk ? res.rows.length <= FETCH_CHUNK : true
                  const rows = append ? rowCache.rows.concat(fetched) : fetched
                  setRowCache({ rows, done })
                  if (!append) setResultPage(1)
                  setResult({ ...res, rows, rowCount: rows.length })
                  const pageCount = Math.max(1, Math.ceil(rows.length / resultPageSize))
                  setNotice(
                    '已取 ' +
                      rows.length +
                      ' 行 · ' +
                      pageCount +
                      ' 页' +
                      (done ? '（到底了）' : '（还能加载更多）') +
                      (usePick ? ' · 只执行了选中部分' : '') +
                      (chunk ? ' · 分页下推' : ''),
                  )
                } else {
                  setResult(null)
                  setRowCache({ rows: [], done: true })
                  setNotice((res.message ?? '执行完成') + (res.affectedRows === undefined ? '' : '（影响 ' + res.affectedRows + ' 行）'))
                }
                return
              }
              if (res.code === 'NEEDS_CONFIRMATION') {
                setPending({ challengeId: res.challengeId, statement: res.statement, reason: res.reason, kind: res.kind })
                return
              }
              setPending(null)
              const message = res.error ?? res.code ?? '执行失败'
              // 显示压缩后的一句（原始整段折叠在「完整报错」里）
              setError(condenseSqlError(message))
              setErrorRaw(message)
              // 从**原始**报错里挖出可能有问题的标识符（精简版可能把它截掉），在编辑器对应位置画红线
              const parsed = parseSqlError(message)
              const range = parsed.word === '' ? null : findWordRange(statement, parsed.word)
              setSqlError(range === null ? null : { word: parsed.word, range, code: parsed.code, message })
            } catch (e) {
              const message = e instanceof Error ? e.message : String(e)
              setError(condenseSqlError(message))
              setErrorRaw(message)
              setSqlError(null)
            } finally {
              setBusy(false)
            }
          },
          // rowCache 要进依赖：追加时按它算偏移；current / resultPageSize 决定方言与页大小
          [attach, current, resultPageSize, rowCache],
        )

        /**
         * 事务执行：把编辑器（或选中）拆成语句数组，交给 host 在同一个连接里跑。
         * 全部是 read → 只读事务（同一快照）；含写则走连接模式，confirm 连接会先弹审批。
         */
        const runScript = useCallback(async () => {
          const box = boxRef.current
          const picked = box && box.selectionStart !== box.selectionEnd ? box.value.slice(box.selectionStart, box.selectionEnd) : ''
          const text = (picked.trim() !== '' ? picked : sqlRef.current).trim()
          if (text === '') return setError('请先写一条 SQL')
          if (!attach) return setError('请先选一个连接')
          // PL/SQL 匿名块整段作为一条语句；普通脚本按分号拆
          const statements = /^\s*(?:BEGIN|DECLARE)\b/i.test(text)
            ? [text]
            : splitSqlStatements(text).map((item) => item.text)
          if (statements.length === 0) return setError('没有可执行的语句')
          setBusy(true)
          setError('')
          setNotice('')
          try {
            const res = await callApi('/execute-script', { id: attach, statements, mode: sqlMode }, workspace)
            if (res.ok) {
              const items = (res.results ?? []).map((item) => ({
                sql: item.statement ?? '',
                result:
                  item.kind === 'query'
                    ? { columns: item.columns, rows: item.rows, rowCount: item.rowCount, truncated: item.truncated }
                    : { columns: null, rows: [], rowCount: 0, message: '执行完成', affectedRows: item.affectedRows },
              }))
              setBatchResults(items)
              setActiveBatch(0)
              setResult(null)
              setRowCache({ rows: [], done: true })
              setResultPage(1)
              setPending(null)
              setSqlError(null)
              setNotice(
                (res.readonly ? '只读事务（同一快照）· ' : '事务已提交 · ') +
                  items.length +
                  ' 条语句' +
                  (res.affectedRows ? ' · 影响 ' + res.affectedRows + ' 行' : ''),
              )
            } else {
              const message = res.error ?? res.code ?? '事务执行失败'
              setError(condenseSqlError(message))
              setErrorRaw(message)
              setSqlError(null)
            }
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e))
          } finally {
            setBusy(false)
          }
        }, [attach, sqlMode, workspace])

        const test = useCallback(async (id) => {
          if (!id) return
          setChecks((prev) => ({ ...prev, [id]: { state: 'testing' } }))
          try {
            const res = await callApi('/test', { id }, workspace)
            if (res.ok) {
              const detail = (res.user ?? '') + ' · ' + res.ms + 'ms' + (res.runner ? ' · ' + res.runner : '')
              setChecks((prev) => ({ ...prev, [id]: { state: 'ok', text: detail } }))
              setNotice({ text: '连接成功：' + (res.user ?? '') + '（' + res.ms + ' ms）', kind: 'ok' })
              setError('')
            } else {
              setChecks((prev) => ({ ...prev, [id]: { state: 'fail', text: res.error ?? '连接失败' } }))
              setError(res.error ?? '连接失败')
            }
          } catch (e) {
            const message = e instanceof Error ? e.message : String(e)
            setChecks((prev) => ({ ...prev, [id]: { state: 'fail', text: message } }))
            setError(message)
          }
        }, [workspace])

        /** 权限标签用中文，不暴露内部代号（改权限走编辑表单，树上只展示）。 */
        const MODE_TEXT = { ro: '只读', confirm: '需审批', rw: '读写' }

        /** 删掉这条连接的脚本（确认走面板内确认条，不依赖 window.confirm）。 */
        const removeConnection = useCallback(
          (conn) => {
            const file = conn.scriptFile ?? conn.id + '.py'
            setConfirm({
              title: '删除连接「' + conn.name + '」',
              desc: '删除脚本 ' + file,
              confirmLabel: '删除',
              extraLabel: null,
              run: async () => {
                setError('')
                try {
                  const del = await fetch(API + '/connections' + (workspace ? '?workspace=' + encodeURIComponent(workspace) : ''), {
                    method: 'DELETE',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ id: conn.id, workspace }),
                  })
                  const payload = await del.json().catch(() => ({}))
                  if (!payload.ok) {
                    setError(payload.error ?? '删除失败')
                    return
                  }
                  setNotice('已删除脚本 ' + file)
                  await refresh()
                } catch (e) {
                  setError(e instanceof Error ? e.message : String(e))
                }
              },
            })
          },
          [refresh, workspace],
        )

        /**
         * 按列名找下标（取不到就用 fallback）。
         *
         * 为什么不能按位置取：HTTP 网关通道返回的是 JSON 对象，键顺序由服务端决定 ——
         * 实测 `{"C":null,"T":"A0","K":"TABLE"}`，注释 C 排在最前面，而 SQL 里写的是
         * `SELECT TABLE_NAME AS T, 'TABLE' AS K, COMMENTS AS C`。host 侧用 Object.keys()
         * 定列序，于是「SQL 里的列顺序」和「返回的 columns 顺序」不一致，按位置取值就全错位
         * （表名位置拿到注释，注释位置拿到 TABLE）。
         *
         * 各方言的 SQL 都给列起了固定别名（T/K/C、COLUMN_NAME/DATA_TYPE/NULLABLE/COMMENTS、
         * N/U/C、O、C），所以**按别名取列**永远正确，按位置取只在不走 HTTP 的库种上碰巧成立。
         */
        const colIndex = (columns, name, fallback) => {
          if (!Array.isArray(columns)) return fallback
          const at = columns.findIndex((c) => String(c).toUpperCase() === String(name).toUpperCase())
          return at >= 0 ? at : fallback
        }

        /**
         * 表名 / 列名在界面上的显示形式。
         *
         * Oracle 系（含达梦、http）的字典里标识符一律大写存储，但我们**显示时转小写** ——
         * 界面上统一小写更好看，也不会让人觉得"表名怎么突然大写了"。
         * 真正的查询照旧用大写（见 queryName），两边职责分开。
         * MySQL / PostgreSQL 原样返回（它们本来就是小写，或大小写敏感）。
         */
        const displayName = (d, name) => (d && d.id === 'oracle' ? String(name).toLowerCase() : String(name))

        /** 查字典时用的名字：Oracle 系要大写，否则 `TABLE_NAME = 'hcm_item'` 查不到。 */
        const queryName = (d, name) => (d && d.id === 'oracle' ? String(name).toUpperCase() : String(name))

        /**
         * 全限定名：引用符由方言决定（Oracle/PG 用 "，MySQL 用 `）。
         * Oracle 系的引号是**区分大小写**的，所以引号内必须用字典里的真实大小写（大写），
         * 不能用界面上显示的小写形式 —— 否则 `SELECT * FROM "hcm_item"` 会报表不存在。
         */
        const qualifiedName = (who, name) => {
          if (!dialect) return String(name)
          const table = dialect.quote(queryName(dialect, name))
          return who === '' ? table : dialect.quote(queryName(dialect, who)) + '.' + table
        }

        /** 表清单：表 + 视图一起列，SQL 由方言决定。 */
        const loadTables = useCallback(
          async (ownerArg) => {
            if (!attach) return
            const who = ownerArg ?? ''
            setBrowseBusy(true)
            setError('')
            try {
              const res = await query(attach, dialect.listSql(who))
              // 切换连接后旧请求可能才回来：认一下是不是当前连接，避免把旧库的表写进新页面
              if (attachRef.current !== attach) return
              if (res.ok) {
                // 按别名取列（http 的 HTTP 通道会打乱键顺序，见 colIndex 的注释）
                const iT = colIndex(res.columns, 'T', 0)
                const iK = colIndex(res.columns, 'K', 1)
                const iC = colIndex(res.columns, 'C', 2)
                memoAttachRef.current = attach
                setTables(
                  res.rows.map((r) => ({
                    name: displayName(dialect, r[iT]),
                    kind: String(r[iK] ?? 'TABLE'),
                    comment: r[iC] == null ? '' : String(r[iC]),
                  })),
                )
                const viewCount = res.rows.filter((r) => String(r[iK]) === 'VIEW').length
                setNotice(
                  (who === '' ? '当前用户' : who) + '：' + (res.rowCount - viewCount) + ' 张表 · ' + viewCount + ' 个视图',
                )
              } else {
                setError(res.error ?? '读取表清单失败')
              }
            } catch (e) {
              setError(e instanceof Error ? e.message : String(e))
            } finally {
              setBrowseBusy(false)
            }
          },
          [attach, dialect, query],
        )

        /** 拉 schema 列表，并默认落在当前用户上。 */
        const loadSchemas = useCallback(async () => {
          if (!attach) return
          setBrowseBusy(true)
          setError('')
          try {
            const res = await query(attach, dialect.schemasSql())
            if (attachRef.current !== attach) return
            if (!res.ok) {
              setError(res.error ?? '读取 schema 失败')
              return
            }
            const list = res.rows.map((r) => String(r[colIndex(res.columns, 'O', 0)]))
            // 优先用上次这个连接选的 schema（本地记忆），没有再问当前用户。
            // 关键是：**先确定 pick，再一次性 setSchemas + setOwner** ——
            // 原来先 setSchemas 再 await 当前用户查询，中间会渲染出第一个 schema（HMCS），
            // 网络稍慢就能看到"先显示错的、过一会才跳到记忆中的"。
            let remembered = ''
            try {
              remembered = window.localStorage.getItem(SKEY('owner:' + attach)) || ''
            } catch {
              remembered = ''
            }
            let pick = list.includes(remembered) ? remembered : ''
            if (pick === '') {
              const me = await query(attach, dialect.currentUserSql)
              if (attachRef.current !== attach) return
              const mine = me.ok && me.rows[0] ? String(me.rows[0][colIndex(me.columns, 'U', 0)]) : ''
              pick = list.includes(mine) ? mine : (list[0] ?? '')
            }
            memoAttachRef.current = attach
            setSchemas(list)
            setOwner(pick)
            await loadTables(pick)
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e))
          } finally {
            setBrowseBusy(false)
          }
        }, [attach, query, loadTables])

        /**
         * 切到数据浏览页（或换连接）时**自动读表清单**，不用再点「读取表清单」按钮。
         * 有连接才读；已经读过这个连接的清单就不重复读（browseOwnerFor 记录属于哪个连接）。
         */
        const browseOwnerForRef = useRef('')
        useEffect(() => {
          if (tab !== 'browse' || attach === '') return
          if (browseOwnerForRef.current === attach && tables.length > 0) return
          if (browseBusy) return
          browseOwnerForRef.current = attach
          loadSchemas()
          // loadSchemas 是 useCallback，但这里只想在「页签 / 连接」变化时读一次
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }, [tab, attach])

        // schema 也按连接记忆（空值不覆盖旧值；只写已经装载完的那个连接）
        useEffect(() => {
          if (attach === '' || owner === '' || memoAttachRef.current !== attach) return
          try {
            window.localStorage.setItem(SKEY('owner:' + attach), owner)
          } catch {
            // localStorage 不可用就算了
          }
        }, [attach, owner])

        // 数据浏览：记住每张连接上次看的表，切回来/重开面板时自动打开
        const tableMemoKey = attach ? SKEY('table:' + attach) : ''
        useEffect(() => {
          if (tableMemoKey === '' || activeTable === '' || memoAttachRef.current !== attach) return
          try {
            window.localStorage.setItem(tableMemoKey, activeTable)
          } catch {
            // localStorage 不可用就算了
          }
        }, [attach, tableMemoKey, activeTable])
        useEffect(() => {
          if (tab !== 'browse' || tableMemoKey === '' || tables.length === 0) return
          if (activeTable !== '') return
          let saved = ''
          try {
            saved = window.localStorage.getItem(tableMemoKey) || ''
          } catch {
            saved = ''
          }
          if (saved !== '' && tables.some((t) => t.name === saved)) openTable(saved)
          // openTable 是 useCallback；这里只在「清单就绪且当前没选表」时恢复一次
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }, [tab, tableMemoKey, tables, activeTable])

        /** 换 schema：清掉当前预览与排序，重拉表清单。 */
        const pickOwner = (next) => {
          setOwner(next)
          setActiveTable('')
          setPreview(null)
          setColumns([])
          loadTables(next)
        }

        const openTable = useCallback(
          async (name, options) => {
            if (!attach || !name) return
            const at = attach
            const who = options?.owner ?? owner
            const limit = options?.limit ?? rowLimit
            const sameTable = name === activeTable
            // 换表回到第 1 页；同一张表翻页时沿用请求里的页码
            const pageNo = Math.max(1, options?.page ?? (sameTable ? page : 1))
            setPage(pageNo)
            setActiveTable(name)
            // 换了表就立刻清空旧结构和旧数据：否则加载那几百毫秒里还显示上一张表的内容
            if (!sameTable) {
              setColumns([])
              setPreview(null)
            }
            setBrowseBusy(true)
            setError('')
            try {
              // 列信息只在「换了表」或「还没有结构」时查：
              // 翻页 / 排序 / 筛选 / 改行数都复用已有结构，省一次数据库往返（应用筛选只刷数据）。
              let colRows = columns
              if (!sameTable || columns.length === 0) {
                const cols = await query(attach, dialect.columnsSql(queryName(dialect, who), queryName(dialect, name)))
                // 连接已切走：这份列结构属于上一张库，直接丢弃
                if (attachRef.current !== at) return
                if (cols.ok) {
                  // 按别名取值、重排成标准顺序 [列名, 类型, 可空, 描述]：
                  // 下游（buildWhere / 表结构渲染 / 筛选构造器）全按位置用，在这里归一次最省事。
                  // 必须按别名取 —— http 的 HTTP 通道会打乱键顺序（见 colIndex 注释）。
                  // 列名显示转小写（Oracle 系字典里是大写）。
                  const iName = colIndex(cols.columns, 'COLUMN_NAME', 0)
                  const iType = colIndex(cols.columns, 'DATA_TYPE', 1)
                  const iNull = colIndex(cols.columns, 'NULLABLE', 2)
                  const iComm = colIndex(cols.columns, 'COMMENTS', 3)
                  // 列名显示小写；SQL 里用无引号的列名（Oracle 系会自动折成大写），不影响语义
                  colRows = (cols.rows ?? []).map((r) => [displayName(dialect, r[iName]), r[iType], r[iNull], r[iComm]])
                } else {
                  colRows = []
                }
                setColumns(colRows)
              }
              // 列名的引用方式跟方言 / 真实大小写走（Oracle 系字典里是大写）
              const colQuote = (n) => dialect.quote(queryName(dialect, n))
              const where = buildWhere(options?.filters ?? filters, colRows, colQuote)
              // 排序只来自「筛选/排序」构造器（列头点击不再排序）
              const orderSql = buildOrderBy(options?.orders ?? orders, colQuote)
              const core =
                'SELECT * FROM ' +
                qualifiedName(who, name) +
                (where === '' ? '' : ' WHERE ' + where) +
                (orderSql === '' ? '' : ' ORDER BY ' + orderSql)
              const offset = (pageNo - 1) * limit
              // 分页交给方言：Oracle 用 ROWNUM（排序要包一层），MySQL / PG 直接 LIMIT / OFFSET
              const sql = dialect.page(core, offset, limit, orderSql !== '')
              const rows = await query(attach, sql)
              // 同样：切连接后晚到的数据不能覆盖新页面
              if (attachRef.current !== at) return
              if (rows.ok) {
                // 摘掉分页辅助列，别让它出现在预览里
                const rnAt = Array.isArray(rows.columns) ? rows.columns.indexOf('DBC_RN') : -1
                if (rnAt >= 0) {
                  rows.columns = rows.columns.filter((_, i) => i !== rnAt)
                  rows.rows = (rows.rows ?? []).map((row) => row.filter((_, i) => i !== rnAt))
                  rows.rowCount = rows.rows.length
                }
                setPreview(rows)
                // 预览本身不弹提示条（占地方）；出错才走下面的 setError
              } else {
                setPreview(null)
                setError(rows.error ?? '预览失败')
              }
            } catch (e) {
              setError(e instanceof Error ? e.message : String(e))
            } finally {
              setBrowseBusy(false)
            }
          },
          [attach, activeTable, columns, filters, orders, page, owner, rowLimit, query],
        )

        /** 查某个表/视图的主键与索引，弹浮层显示（表清单右键进来）。 */
        const showKeys = async (t) => {
          setObjMenu(null)
          if (!attach || !t) return
          const who = owner
          try {
            const tableName = queryName(dialect, t.name)
            const pk = await query(attach, dialect.pkSql(queryName(dialect, who), tableName))
            const idx = await query(attach, dialect.indexSql(queryName(dialect, who), tableName))
            // 一个索引可能有多列，按索引名归并（按别名取列，别依赖顺序）
            const iN = colIndex(idx.columns, 'N', 0)
            const iU = colIndex(idx.columns, 'U', 1)
            const iC = colIndex(idx.columns, 'C', 2)
            const byName = new Map()
            for (const r of idx.ok ? idx.rows ?? [] : []) {
              const name = displayName(dialect, r[iN])
              if (!byName.has(name)) byName.set(name, { name, unique: String(r[iU]) === 'UNIQUE', cols: [] })
              byName.get(name).cols.push(displayName(dialect, r[iC]))
            }
            const iPK = colIndex(pk.columns, 'C', 0)
            setKeyPanel({
              table: (who === '' ? '' : who + '.') + t.name,
              pk: pk.ok ? (pk.rows ?? []).map((r) => displayName(dialect, r[iPK])) : [],
              indexes: [...byName.values()],
              error: pk.ok && idx.ok ? '' : pk.error ?? idx.error ?? '读取失败',
            })
          } catch (e) {
            setKeyPanel({ table: t.name, pk: [], indexes: [], error: e instanceof Error ? e.message : String(e) })
          }
        }

        /** 翻页：重新查库取那一页。 */
        const gotoPage = (next) => {
          const n = Math.max(1, next)
          setPage(n)
          if (activeTable) openTable(activeTable, { page: n })
        }

        /** 拖动分隔条调整上区高度（120–900px），松手时写入 localStorage。 */
        /** 拖动横分隔条调整上区高度（120–900px），松手写入 localStorage。 */
        const startResize = (event) =>
          dragSize(event, {
            boxRef: topBoxRef,
            read: () => topHeightRef.current,
            min: 120,
            max: 900,
            axis: 'y',
            // 同编辑器：拖动中同步 state，避免只写 inline 导致的高度不跟随
            onLive: (h) => setTopHeight(h),
            onDone: (h) => {
              setTopHeight(h)
              try {
                window.localStorage.setItem(SKEY('browseTop'), String(h))
              } catch {
                // localStorage 不可用就算了，不影响使用
              }
            },
          })

        /** 拖动竖分隔条调整「表列表」栏宽度（140–720px），松手写入 localStorage。 */
        const startColResize = (event) => {
          // 上限按**容器实际宽度**算：侧边栏窄的时候如果还按固定 720 放行，
          // 右边的表结构会被挤没；而 CSS 的 maxWidth:55% 又会让拖动看起来"没反应"。
          // 这里改成"右侧至少留 220px"，上限动态跟着容器走。
          const box = treeBoxRef.current
          const parent = box && box.parentElement ? box.parentElement : null
          const parentW = parent ? parent.getBoundingClientRect().width : 600
          const maxW = Math.max(200, Math.round(parentW) - 220)
          return dragSize(event, {
            boxRef: treeBoxRef,
            read: () => leftWidthRef.current,
            min: 140,
            max: maxW,
            axis: 'x',
            // 拖动过程中同步 state：只靠 inline 目标元素若是 flex 简写就容易被 React 覆盖
            onLive: (w) => setLeftWidth(w),
            onDone: (w) => {
              setLeftWidth(w)
              try {
                window.localStorage.setItem(SKEY('browseLeft'), String(w))
              } catch {
                // localStorage 不可用就算了
              }
            },
          })
        }

        /** 换预览行数：回到第 1 页并按新行数重查。 */
        const changeRowLimit = (next) => {
          setRowLimit(next)
          setPage(1)
          if (activeTable) openTable(activeTable, { limit: next, page: 1 })
        }

        // ---- 筛选 / 排序构造器（Navicat 那种多条件面板）----
        const addFilter = () => {
          setFilters([...filters, { col: '', op: '=', value: '', on: true, join: 'and' }])
        }
        const updateFilter = (index, patch) => {
          setFilters(filters.map((f, i) => (i === index ? { ...f, ...patch } : f)))
        }
        const removeFilter = (index) => {
          setFilters(filters.filter((_, i) => i !== index))
        }
        const addOrder = () => {
          setOrders([...orders, { col: '', dir: 'asc' }])
        }
        const updateOrder = (index, patch) => {
          setOrders(orders.map((o, i) => (i === index ? { ...o, ...patch } : o)))
        }
        const removeOrder = (index) => {
          setOrders(orders.filter((_, i) => i !== index))
        }

        /** 应用筛选 & 排序：回到第 1 页重查。 */
        const applyFilters = () => {
          setPage(1)
          if (activeTable) openTable(activeTable, { filters, orders, page: 1 })
        }

        /** 清空全部条件并重查。 */
        const clearFilters = () => {
          setFilters([])
          setOrders([])
          setPage(1)
          if (activeTable) {
            openTable(activeTable, { filters: [], orders: [], page: 1 })
          }
        }

        /** 当前生效的条件条数（工具栏上提示用）。 */
        const activeConditionCount =
          filters.filter((f) => f.col !== '').length + orders.filter((o) => o.col !== '').length

        /**
         * 把当前表 + 当前筛选/排序丢进 SQL 控制台，细查交给那边。
         * 这里才是「带着条件走」的地方：跳过去的语句就是预览正在用的那条。
         */
        const openInSqlConsole = () => {
          if (!activeTable || !dialect) return
          const colQuote = (n) => dialect.quote(queryName(dialect, n))
          const where = buildWhere(filters, columns, colQuote)
          const order = buildOrderBy(orders, colQuote)
          const core =
            'SELECT * FROM ' +
            qualifiedName(owner, activeTable) +
            (where === '' ? '' : ' WHERE ' + where) +
            (order === '' ? '' : ' ORDER BY ' + order)
          // 分页同样走方言：Oracle 要包一层，MySQL / PG 直接 LIMIT
          setSql(dialect.page(core, 0, rowLimit, order !== ''))
          setTab('sql')
        }

        // ---- SQL 编辑器：智能提示 / 缩写替换 / 美化 ----
        const boxRef = useRef(null)
        /** 候选浮层：{ list, index, x, y } */
        const [sqlSuggest, setSqlSuggest] = useState(null)
        /** 执行报错在编辑器里标出来的位置（红波浪线）：{ word, range, code, message } */
        /** 缩写替换表：读写必须同一套规则（parseShortcutFile ↔ stringifyShortcuts），否则自己写出的值读回来会多前导空格。 */
        const [replacePairs, setReplacePairs] = useState(() => {
          try {
            const saved = window.localStorage.getItem('dsh-db-console.autoReplace')
            return saved ? parseShortcutFile(saved) : DEFAULT_AUTO_REPLACES
          } catch {
            return DEFAULT_AUTO_REPLACES
          }
        })
        const [replaceDraft, setReplaceDraft] = useState('')
        /**
         * 美化规则。
         *
         * 原来支持读 PL/SQL Developer 的 `.br` 文件，后来去掉了：那个文件 46 项里真正影响
         * SQL 排版的只有十项，剩下的都是 PL/SQL 代码块（存储过程）的东西，面板里用不到。
         * 现在直接把那十项按 PL/SQL 的默认值内置（见 DEFAULT_FORMAT_RULES）。
         */
        const formatRules = DEFAULT_FORMAT_RULES
        /** 语法高亮配色（textarea 文字透明，颜色由下面垫的高亮层显示）。 */
        const hlRef = useRef(null)
        const [hlStyle, setHlStyle] = useState(() => loadHlStyle(theme))
        // 切深浅主题时换成该主题自己那套：两套分开存，避免深色底配浅色字
        useEffect(() => {
          setHlStyle(loadHlStyle(theme))
        }, [theme])
        /** 缺驱动时自动安装开关：写 settings.json。 */
        const saveAutoInstallDrivers = async (checked) => {
          const next = !!checked
          setStatus((prev) => (prev ? { ...prev, autoInstallDrivers: next } : prev))
          try {
            const res = await callApi('/settings', { autoInstallDrivers: next }, workspace)
            if (!res || !res.ok) {
              setStatus((prev) => (prev ? { ...prev, autoInstallDrivers: !next } : prev))
              setError((res && res.error) || '保存自动安装开关失败')
              return
            }
            await refresh()
            setNotice(next ? '缺驱动时将自动安装（首次使用需联网）' : '已关闭缺驱动自动安装')
            setError('')
          } catch (e) {
            setStatus((prev) => (prev ? { ...prev, autoInstallDrivers: !next } : prev))
            setError(e instanceof Error ? e.message : String(e))
          }
        }

        /** 常驻 worker 总开关：写 settings.json，立即生效。 */
        const saveKeepAlive = async (enabled) => {
          try {
            const res = await callApi('/settings', { keepAliveEnabled: !!enabled }, workspace)
            if (res.ok) {
              setKeepAlive(res.settings.keepAliveEnabled === true)
              setNotice(enabled ? '常驻连接已开启（只读查询按热点复用）' : '常驻连接已关闭')
              setError('')
            } else {
              setError(res.error ?? '保存常驻开关失败')
            }
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e))
          }
        }

        /** 连接级常驻覆盖：写 keepalive.json，mode = always / never / auto。 */
        const saveKeepAliveOverride = async (connId, mode) => {
          try {
            const res = await callApi('/keepalive', { id: connId, mode }, workspace)
            if (res.ok) {
              setKeepAliveOverrides(res.overrides ?? {})
              setNotice(
                mode === 'always'
                  ? '「' + connId + '」已设为强制常驻'
                  : mode === 'never'
                    ? '「' + connId + '」已设为禁止常驻'
                    : '「' + connId + '」恢复为跟随自动',
              )
              setError('')
            } else {
              setError(res.error ?? '保存常驻覆盖失败')
            }
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e))
          }
        }

        /**
         * 「设置」面板：语法高亮 / 美化规则 / 缩写替换都收在这里。
         * 执行放编辑器右上角，设置类的东西不该和它挤在同一条工具栏上。
         */
        const [showSettings, setShowSettings] = useState(false)
        /** 锁等待超时：失焦时写 settings.json（0 = 不设），所有连接共用。 */
        const saveLockTimeout = async (seconds) => {
          const value = Math.min(600, Math.max(0, Math.round(Number(seconds) || 0)))
          try {
            const res = await callApi('/settings', { lockTimeoutSeconds: value }, workspace)
            if (res.ok) {
              setLockTimeout(res.settings.lockTimeoutSeconds ?? value)
              setNotice('锁等待超时已设为 ' + value + ' 秒')
              setError('')
            } else {
              setError(res.error ?? '保存锁等待超时失败')
            }
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e))
          }
        }
        /** 插件级 Oracle Instant Client 默认路径：所有 Oracle 连接共用；留空 = 自动检测/复用。 */
        const saveOracleClient = async (value) => {
          const next = String(value ?? '').trim()
          try {
            const res = await callApi('/settings', { oracleClient: next }, workspace)
            if (res.ok) {
              setOracleClient(res.settings && typeof res.settings.oracleClient === 'string' ? res.settings.oracleClient : next)
              setNotice(next ? 'Oracle Client 路径已保存' : 'Oracle Client 已恢复自动检测')
              setError('')
            } else {
              setError(res.error ?? '保存 Oracle Client 路径失败')
            }
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e))
          }
        }
        /** 设置浮层的位置（点齿轮时按按钮位置算） */
        const [settingsPos, setSettingsPos] = useState({ top: 120, left: 60 })
        const settingsRef = useRef(null)
        // 达梦客户端扫描 / 导入：dmClients 为 null 表示还没扫过
        const [dmClients, setDmClients] = useState(null)
        const [dmClientsBusy, setDmClientsBusy] = useState(false)
        const [dmClientsBits, setDmClientsBits] = useState(null)
        const [dmClientsError, setDmClientsError] = useState('')
        const [dmImporting, setDmImporting] = useState('')
        const [dmImportMsg, setDmImportMsg] = useState(null)
        const scanDmClients = useCallback(async () => {
          setDmClientsBusy(true)
          setDmClientsError('')
          try {
            const res = await callApi('/dm-clients', undefined, workspace)
            if (res && res.ok) {
              setDmClients(Array.isArray(res.clients) ? res.clients : [])
              setDmClientsBits(typeof res.pythonBits === 'number' ? res.pythonBits : null)
            } else {
              setDmClientsError((res && res.error) || '扫描达梦客户端失败')
            }
          } catch (e) {
            setDmClientsError(e instanceof Error ? e.message : String(e))
          } finally {
            setDmClientsBusy(false)
          }
        }, [workspace])
        // 只在设置打开时扫描，避免首屏无谓 IO
        useEffect(() => {
          if (!showSettings) return
          if (dmClients === null) scanDmClients()
        }, [showSettings, dmClients, scanDmClients])
        /** 导入选中的达梦客户端 DLL（只复制到插件目录，不碰源目录）。 */
        const importDmClient = async (client) => {
          if (dmImporting) return
          setDmImporting(client.path)
          setDmImportMsg(null)
          try {
            const res = await callApi('/dm-client/import', { path: client.path }, workspace)
            if (res && res.ok) {
              const copied = Array.isArray(res.copied) ? res.copied.length : 0
              setDmImportMsg({
                kind: 'ok',
                text: '已导入 ' + copied + ' 个 DLL 到 ' + String(res.target ?? '') + '，请重连达梦连接验证。',
              })
            } else {
              setDmImportMsg({ kind: 'error', text: (res && res.error) || '导入达梦客户端失败' })
            }
          } catch (e) {
            setDmImportMsg({ kind: 'error', text: e instanceof Error ? e.message : String(e) })
          } finally {
            setDmImporting('')
          }
        }
        /** 设置浮层内的浮动滚动条：{top,height}，null = 不显示 */
        const [popBar, setPopBar] = useState(null)
        const syncPopBar = useCallback(() => {
          const el = settingsRef.current
          if (!el) return setPopBar(null)
          const overflow = el.scrollHeight - el.clientHeight
          if (overflow <= 1) return setPopBar(null)
          const height = Math.max(28, (el.clientHeight / el.scrollHeight) * el.clientHeight)
          const ratio = Math.min(1, Math.max(0, el.scrollTop / overflow))
          setPopBar({ top: ratio * (el.clientHeight - height), height })
        }, [])
        const startPopDrag = (event) => {
          event.preventDefault()
          event.stopPropagation()
          const el = settingsRef.current
          if (!el || !popBar) return
          const startY = event.clientY
          const startTop = el.scrollTop
          const overflow = el.scrollHeight - el.clientHeight
          const track = el.clientHeight - popBar.height
          if (overflow <= 0 || track <= 0) return
          const move = (e) => {
            const delta = ((e.clientY - startY) / track) * overflow
            el.scrollTop = Math.min(overflow, Math.max(0, startTop + delta))
            syncPopBar()
          }
          const up = () => {
            window.removeEventListener('mousemove', move)
            window.removeEventListener('mouseup', up)
            syncPopBar()
          }
          window.addEventListener('mousemove', move)
          window.addEventListener('mouseup', up)
        }
        useEffect(() => {
          syncPopBar()
        }, [showSettings, syncPopBar])
        // 设置浮层打开时按 Esc 关闭
        useEffect(() => {
          if (!showSettings) return undefined
          const onKey = (e) => {
            if (e.key === 'Escape') setShowSettings(false)
          }
          window.addEventListener('keydown', onKey)
          return () => window.removeEventListener('keydown', onKey)
        }, [showSettings])
        /** 缩写表的读写状态（文件在插件目录，面板上不再需要填路径）。 */
        const [shortcutBusy, setShortcutBusy] = useState(false)

        const saveHlStyle = (next) => {
          setHlStyle(next)
          try {
            window.localStorage.setItem(HL_STORE_KEY(theme), JSON.stringify(next))
          } catch {
            // localStorage 不可用就算了
          }
        }
        const patchHlStyle = (kind, patch) => saveHlStyle({ ...hlStyle, [kind]: { ...hlStyle[kind], ...patch } })
        const setHlEnabled = (enabled) => saveHlStyle({ ...hlStyle, enabled })
        const setCustomWords = (text) =>
          saveHlStyle({ ...hlStyle, customWords: String(text).split(/[\s,;]+/).filter((w) => w !== '') })

        /**
         * 读缩写替换表。
         * 存插件自己的文件（~/.dsh/db-console/shortcuts.txt）；首次由 host 从
         * PL/SQL Developer 的 shortcuts.txt 复制一次。面板上不再需要填路径。
         */
        const loadShortcuts = async () => {
          setShortcutBusy(true)
          setError('')
          try {
            const res = await callApi('/shortcuts', { action: 'read' }, workspace)
            if (!res.ok) {
              setError(res.error ?? '读取缩写表失败')
              return
            }
            setReplacePairs(parseShortcutFile(res.text))
            setReplaceDraft(res.text)
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e))
          } finally {
            setShortcutBusy(false)
          }
        }

        /** 保存缩写表到插件自己的文件（读写同一个文件，读写规则也同一套）。 */
        const saveShortcuts = async () => {
          setShortcutBusy(true)
          setError('')
          try {
            const res = await callApi('/shortcuts', { action: 'save', text: replaceDraft }, workspace)
            if (!res.ok) {
              setError(res.error ?? '保存缩写表失败')
              return
            }
            setReplacePairs(parseShortcutFile(replaceDraft))
            setNotice('缩写表已保存到 ' + (res.path ?? ''))
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e))
          } finally {
            setShortcutBusy(false)
          }
        }

        // 进 SQL 页时读一次缩写表（文件在插件目录，首次由 host 从 PL/SQL 的复制过来）。
        // 面板上不再有「定义文件」，所以这里自动读。
        useEffect(() => {
          if (tab !== 'sql') return
          loadShortcuts()
          // loadShortcuts 是每次渲染新建的函数，故意不进依赖 —— 只在切到这个页签时读一次
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }, [tab])

        /** 行号栏已去掉；只同步高亮层与输入框。 */
        const syncScroll = (event) => {
          const top = event.target.scrollTop
          const left = event.target.scrollLeft
          if (hlRef.current) {
            hlRef.current.scrollTop = top
            hlRef.current.scrollLeft = left
          }
          closeSuggest()
        }

        /**
         * 提示词源（带类别，供排序用）：关键字 + 函数 + 表/视图 + 表别名 + 当前表的列。
         *
         * 别名单列一类：WHERE / ON / HAVING（含其后的 AND / OR）后面最常写「别名.列」，
         * 那里让别名排第一比让函数排第一更顺手。
         */
        const suggestEntries = () => {
          const out = []
          for (const k of SQL_KEYWORDS) out.push({ name: k, kind: 'keyword' })
          // 按当前连接的库种补上方言关键字（Oracle 的 ROWNUM / MySQL 的 LIMIT 之类）
          const driver = String(current?.driver ?? '').toLowerCase()
          const dialect = driver !== '' ? driver : String(dialectForConn(current) ?? '')
          for (const k of DIALECT_KEYWORDS[dialect] ?? []) out.push({ name: k, kind: 'keyword' })
          for (const f of SQL_FUNCTIONS) out.push({ name: f, kind: 'function' })
          // SQL 页自己读到的表清单优先；没有就退回数据浏览页那份
          const names = sqlTables.length > 0 ? sqlTables : tables.map((t) => t.name)
          for (const n of names) out.push({ name: n, kind: 'table' })
          // 别名来自 SQL 里 FROM / JOIN 后面解析出的那张映射（键里既有表名也有别名）。
          // parseSqlTables 返回的键是大写，这里转成界面用的显示形式（Oracle 系 → 小写）。
          const d = dialectForConn(current)
          for (const a of Object.keys(parseSqlTables(sql))) out.push({ name: displayName(d, a), kind: 'alias' })
          for (const c of columns) out.push({ name: String(c[0]), kind: 'column' })
          return out
        }

        const closeSuggest = () => setSqlSuggest(null)

        /** 光标处插入候选词（替换掉已经打了一半的前缀）。 */
        /**
         * 把候选插到光标处。
         * 候选项可以是字符串，也可以是 { label, insert }（如「(所有列)」显示中文、插入 `*`）。
         */
        const insertSuggestion = (item) => {
          const box = boxRef.current
          if (!box) return
          const text = typeof item === 'string' ? item : String(item?.insert ?? item?.name ?? '')
          if (text === '') return
          const caret = box.selectionStart
          const before = sql.slice(0, caret)
          const m = before.match(/([A-Za-z_][A-Za-z0-9_$#]*)$/)
          const start = m ? caret - m[1].length : caret
          const next = sql.slice(0, start) + text + sql.slice(caret)
          setSql(next)
          closeSuggest()
          const to = start + text.length
          requestAnimationFrame(() => {
            if (boxRef.current) boxRef.current.selectionStart = boxRef.current.selectionEnd = to
          })
        }

        /**
         * SQL 控制台的补全对象：整库的表清单 + 每张表的列（缓存）。
         * 数据浏览页虽然也有 tables/columns，但那是「当前选中的那张表」，
         * 而这里要的是「库里有啥、每张表有啥列」，所以单独维护一份。
         */
        /** 按连接隔离的对象清单：connId → { owner, tables }；列缓存同样用 cacheKey(connId, name) 隔离。 */
        const [sqlObjectsByConn, setSqlObjectsByConn] = useState({})
        const sqlObjects = sqlObjectsByConn[attach] ?? { owner: '', tables: [] }
        const sqlTables = sqlObjects.tables
        const sqlOwner = sqlObjects.owner

        const [sqlColumns, setSqlColumns] = useState({})
        /**
         * 正在读表清单的连接集合 + 每个连接的加载状态。
         *
         * **必须按连接记录，不能用一个全局布尔**：多窗口各连不同库时，全局布尔会让
         * 第二个库的读取被第一个挡住 —— 表现为"有的窗口表清单一直出不来，切走再切回才有"。
         * 用 Set 之后不同连接可以并行读，同一个连接也不会重复发请求。
         */
        const sqlLoadingRef = useRef(new Set())
        const [sqlLoadingConns, setSqlLoadingConns] = useState({})
        /** 每个连接最近一次读表清单的失败原因（成功后清掉）—— 用来在地址上标红。 */
        const [sqlReadErrorConns, setSqlReadErrorConns] = useState({})
        /** 只反映**当前这个连接**是否在读，切到别的连接不会误显示。 */
        const sqlObjectsLoading = !!sqlLoadingConns[attach]
        /**
         * 当前连接读表清单的状态：loading / ok / error / ''（还没读过）。
         * 「读过」的判据是 **sqlObjectsByConn 里有记录**，不是「表数 > 0」——
         * 空库（0 张表）也算读成功，否则会反复重查。
         * 失败只记录、**不自动重试**，所以不会一直查；切走再切回才会重新试。
         */
        const sqlReadState = sqlObjectsLoading
          ? 'loading'
          : sqlReadErrorConns[attach]
            ? 'error'
            : sqlObjectsByConn[attach]
              ? 'ok'
              : ''

        /**
         * 补全对象的缓存 key 一律带上连接 id。
         * 两个库可能有同名表但列不同，只按表名缓存会串。
         */
        const cacheKey = (connId, name) => String(connId) + '\u0000' + String(name).toUpperCase()

        /** 切到 SQL 页（或换连接）时自动读一次表清单 —— 不读的话表名根本提示不出来。 */
        useEffect(() => {
          if (tab !== 'sql' || attach === '') return
          // 已经读过这个连接（记录存在，**空库也算**）就不用再读
          if (sqlObjectsByConn[attach]) return
          // 这个连接正在读就不重复发请求；**别的连接在读不影响它**（Set 按连接记）
          const connId = attach
          if (sqlLoadingRef.current.has(connId)) return
          const d = dialectForConn(current)
          if (!d) return
          let alive = true
          sqlLoadingRef.current.add(connId)
          setSqlLoadingConns((prev) => ({ ...prev, [connId]: true }))
          const run = async () => {
            try {
              const me = await query(connId, d.currentUserSql)
              const who = me.ok && me.rows[0] ? String(me.rows[0][colIndex(me.columns, 'U', 0)]) : ''
              const res = await query(connId, d.listSql(who))
              if (!alive) return
              // **成功才写缓存**（含空库）：写进去就代表"这个连接读过了"，effect 不会再来一次。
              // 失败时千万不要写空数组 —— 那会让 effect 反复重跑，变成一直查库。
              if (!res.ok) {
                setSqlReadErrorConns((prev) => ({ ...prev, [connId]: res.error ?? '读取表清单失败' }))
                return
              }
              const list = res.rows.map((r) => displayName(d, r[colIndex(res.columns, 'T', 0)]))
              setSqlObjectsByConn((prev) => ({ ...prev, [connId]: { owner: who, tables: list } }))
              setSqlReadErrorConns((prev) => {
                if (!prev[connId]) return prev
                const next = { ...prev }
                delete next[connId]
                return next
              })
            } catch (e) {
              // 提示用的对象读不到，也不该拦住写 SQL —— 记下来标红，**不自动重试**
              setSqlReadErrorConns((prev) => ({
                ...prev,
                [connId]: e instanceof Error ? e.message : String(e),
              }))
            } finally {
              // 一定要清掉这个连接的 loading 标记（不管 alive），否则它会被永久挡住
              sqlLoadingRef.current.delete(connId)
              setSqlLoadingConns((prev) => {
                if (!prev[connId]) return prev
                const next = { ...prev }
                delete next[connId]
                return next
              })
            }
          }
          run()
          return () => {
            alive = false
            sqlLoadingRef.current.delete(connId)
          }
          // 依赖里**故意没有 sqlObjectsLoading**（它是输出，不是输入）；也没有 query（每次渲染新建）
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }, [tab, attach, current, sqlObjectsByConn])

        /**
         * 按需把某张表的列读进来（同一张表只查一次）。
         *
         * **查字典时要把表名转大写**（只对 Oracle 系）：Oracle / 达梦 / http 的
         * USER_TAB_COLUMNS.TABLE_NAME 一律是大写，用户手写的小写 `from hcm_item hi`
         * 直接拿去查会返回 0 行，于是列缓存是空数组、`hi.` 后面永远没有列提示。
         * MySQL / PostgreSQL 的表名本身可能是小写，所以只有 oracle 方言才转。
         * 缓存 key 不受影响 —— cacheKey 内部本来就做了 toUpperCase。
         */
        const ensureColumns = useCallback(
          async (tableName) => {
            // key 带连接 id：换连接后不会误用另一个库同名表的列
            const key = cacheKey(attach, tableName)
            if (sqlColumns[key] !== undefined) return
            const d = dialectForConn(current)
            if (attach === '' || !d) return
            const lookupName = queryName(d, tableName)
            setSqlColumns((prev) => (prev[key] === undefined ? { ...prev, [key]: [] } : prev))
            try {
              const res = await query(attach, d.columnsSql(sqlOwner, lookupName))
              if (res.ok) {
                // 按别名 COLUMN_NAME 取（http 的 HTTP 通道键顺序不可靠）；
                // 显示时转小写（Oracle 系字典里是大写），见 displayName 的注释
                const iName = colIndex(res.columns, 'COLUMN_NAME', 0)
                setSqlColumns((prev) => ({ ...prev, [key]: res.rows.map((r) => displayName(d, r[iName])) }))
              }
            } catch {
              // 读不到就当没有
            }
          },
          [attach, current, sqlOwner, sqlColumns, query],
        )

        /**
         * 给 suggestQualified 用：别名/表名 → 该表的列；没缓存就顺手异步拉一次。
         *
         * `text` 必须显式传入**当前**的编辑器内容。不能用 state `sql` —— onSqlChange 里
         * setSql(value) 是异步的，这一轮渲染里 sql 还是上一次的值，于是「刚敲完 FROM 就回去
         * 改 SELECT 里的别名.」永远解析不到别名（表现为点号后面没有列提示）。
         */
        const columnLookup = (qualifier, text) => {
          const map = parseSqlTables(text ?? sql)
          const table = map[String(qualifier ?? '').toUpperCase()]
          if (!table) return null
          const key = cacheKey(attach, table)
          const cols = sqlColumns[key]
          if (cols === undefined) {
            ensureColumns(table)
            return null
          }
          return cols
        }

        /**
         * 撤销 / 重做。
         *
         * 编辑器是**受控组件**（value={sql}），每次输入都重渲染，浏览器的原生 undo 栈会失效 ——
         * Ctrl+Z 什么都不做。所以自己维护一份历史：
         *   - `sql` 变化时防抖记一步（连续打字合并成一步，否则每敲一个字符一步，撤销起来很烦）；
         *   - Ctrl+Z 撤销、Ctrl+Shift+Z / Ctrl+Y 重做；
         *   - 撤销 / 重做本身也会改 sql，用 applyingHistoryRef 挡住、避免把这两步又记进历史。
         */
        const historyRef = useRef({ stack: [''], index: 0 })
        const applyingHistoryRef = useRef(false)
        const histTimerRef = useRef(0)

        useEffect(() => {
          if (applyingHistoryRef.current) return
          window.clearTimeout(histTimerRef.current)
          histTimerRef.current = window.setTimeout(() => {
            const h = historyRef.current
            if ((h.stack[h.index] ?? '') === sql) return
            // 新的输入会砍掉「重做」分支
            h.stack = h.stack.slice(0, h.index + 1)
            h.stack.push(sql)
            h.index = h.stack.length - 1
            // 别让历史无限长
            while (h.stack.length > 200) {
              h.stack.shift()
              h.index -= 1
            }
          }, 350)
          return () => window.clearTimeout(histTimerRef.current)
        }, [sql])

        /** delta = -1 撤销，+1 重做。 */
        const stepHistory = (delta) => {
          const h = historyRef.current
          const next = h.index + delta
          if (next < 0 || next >= h.stack.length) return
          h.index = next
          applyingHistoryRef.current = true
          const text = h.stack[next]
          setSql(text)
          closeSuggest()
          // 光标放到末尾；下个宏任务再放开「正在应用历史」的标记
          requestAnimationFrame(() => {
            const box = boxRef.current
            if (box) box.selectionStart = box.selectionEnd = text.length
          })
          window.setTimeout(() => {
            applyingHistoryRef.current = false
          }, 0)
        }

        const onSqlChange = (event) => {
          const value = event.target.value
          setSql(value)
          closeSuggest()
          const caret = event.target.selectionStart ?? value.length
          // 先把 SQL 里出现过的表的列提前读起来。
          // 否则第一次敲 `a.` 时列还在路上，会什么都不弹（要退格再敲才有），很像坏了。
          for (const table of Object.values(parseSqlTables(value))) ensureColumns(table)
          // 关键：判断子句上下文时**把正在输入的那个词切掉**。
          // 否则一打完 FROM，clauseContext 就认为「已经在 FROM 后面」，于是只留表名，
          // 关键字候选被过滤空 → 下拉框刚好在词打全的瞬间消失（用户实测的毛病）。
          const wordMatch = value.slice(0, caret).match(/[A-Za-z_][A-Za-z0-9_$#]*$/)
          const typedWord = wordMatch ? wordMatch[0] : ''
          const context = clauseContext(value, typedWord ? caret - typedWord.length : caret)
          // `别名.` 属于限定符场景，这时只提示那张表的列；SELECT 后面还多给一个「(所有列)」
          // 注意把 value 一起传进去：columnLookup 不能用 state sql（那是上一次的内容）
          const qualified = suggestQualified(value, caret, (q) => columnLookup(q, value), { context })
          const list =
            qualified === null
              ? suggestCandidates(value, caret, suggestEntries(), context)
              : qualified
          if (list.length > 0) {
            const pt = caretPoint(event.target)
            setSqlSuggest({ list, index: 0, x: pt ? pt.x : 0, y: pt ? pt.y : 0 })
          }
        }

        const onKeyDown = (event) => {
          const mod = event.ctrlKey || event.metaKey
          // 撤销 / 重做：受控 textarea 的原生 undo 用不了，走自己的历史栈
          if (mod && event.key.toLowerCase() === 'z') {
            event.preventDefault()
            stepHistory(event.shiftKey ? 1 : -1)
            return
          }
          // Ctrl+D：美化（和工具栏「美化」按钮同一个动作）。浏览器默认会用它加书签，先挡掉
          if (mod && event.key.toLowerCase() === 'd') {
            event.preventDefault()
            if (sql.trim() !== '') setSql(formatSql(sql, formatRules))
            closeSuggest()
            return
          }
          // 候选浮层开着时，方向键 / Tab / Enter / Esc 先归它用
          if (sqlSuggest && sqlSuggest.list.length > 0) {
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              setSqlSuggest({ ...sqlSuggest, index: Math.min(sqlSuggest.index + 1, sqlSuggest.list.length - 1) })
              return
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault()
              setSqlSuggest({ ...sqlSuggest, index: Math.max(sqlSuggest.index - 1, 0) })
              return
            }
            if (event.key === 'Tab' || event.key === 'Enter') {
              event.preventDefault()
              insertSuggestion(sqlSuggest.list[sqlSuggest.index])
              return
            }
            if (event.key === 'Escape') {
              event.preventDefault()
              closeSuggest()
              return
            }
          }
          // 空格触发缩写替换（仿 PL/SQL Developer：打 s* 再空格 → SELECT * FROM）
          if (event.key === ' ' && replacePairs.length > 0) {
            const box = event.target
            const hit = applyAutoReplace(box.value, box.selectionStart, replacePairs)
            if (hit) {
              event.preventDefault()
              setSql(hit.text)
              closeSuggest()
              const to = hit.caret
              requestAnimationFrame(() => {
                if (boxRef.current) boxRef.current.selectionStart = boxRef.current.selectionEnd = to
              })
              return
            }
          }
          if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
            event.preventDefault()
            run(undefined)
          }
        }

        /**
         * 权限模式标签：**只读展示**。
         * 改权限只走「编辑连接」表单，避免误点把只读切成可写。
         */
        const modeBadge = (mode) => {
          const m = mode ?? 'ro'
          const cls = 'dbc-badge' + (m === 'ro' ? '' : ' ' + m)
          return h('span', { className: cls, title: 'Agent 权限：' + (MODE_TEXT[m] ?? m) }, MODE_TEXT[m] ?? m)
        }

        /** 分组（含子分组）里的连接数。 */
        const countGroupConnections = (group) => {
          let n = (group.connections ?? []).length
          for (const child of group.children ?? []) n += countGroupConnections(child)
          return n
        }

        /** 按 id 找分组名（内联输入条上显示「将放进哪个分组」）。 */
        const findGroupName = (list, id) => {
          for (const group of list ?? []) {
            if (group.id === id) return group.name
            const hit = findGroupName(group.children, id)
            if (hit) return hit
          }
          return null
        }

        /**
         * 连接下拉框的分组结构：照 tree.json 的分组层级组织，嵌套分组拍平成「A / B」。
         *
         * 兜底很重要：tree 里没列到的连接（tree 读失败、或刚建还没归组）
         * 归到「（其他）」，否则会从下拉框里消失、选都选不到。
         */
        const connGroupNodes = () => {
          const seen = new Set()
          const nodes = []
          const walk = (groups, prefix) => {
            for (const group of groups ?? []) {
              const path = prefix === '' ? group.name : prefix + ' / ' + group.name
              const conns = (group.connections ?? []).filter((c) => !seen.has(c.id))
              conns.forEach((c) => seen.add(c.id))
              nodes.push({ label: path, conns })
              walk(group.children ?? [], path)
            }
          }
          if (tree) {
            walk(tree.groups, '')
            const rest = (tree.connections ?? []).filter((c) => !seen.has(c.id))
            rest.forEach((c) => seen.add(c.id))
            if (rest.length > 0) nodes.push({ label: '（未分组）', conns: rest })
          }
          const orphan = connections.filter((c) => !seen.has(c.id))
          if (orphan.length > 0) nodes.push({ label: '（其他）', conns: orphan })
          return nodes
        }

        /**
         * 页内连接选择行（对齐 dsh-db-tool：选择器在页里，顶栏只放页签）。
         *
         * options.vertical：放在 SQL 控制台左侧窄栏里时改成竖排（下拉框占满宽度）。
         */
        const connPicker = (extra, options) => {
          const nodes = connGroupNodes()
          // 只有真的存在命名分组时才用 optgroup；整库都没分组时平铺，不加多余的「（未分组）」层
          const hasGroups = nodes.some((node) => !node.label.startsWith('（'))
          const connOptions = nodes.flatMap((node) => {
            if (node.conns.length === 0) return []
            const opts = node.conns.map((c) =>
              h('option', { key: c.id, value: c.id }, c.name + (c.broken ? '（脚本损坏）' : '')),
            )
            return hasGroups ? [h('optgroup', { key: 'g:' + node.label, label: node.label }, opts)] : opts
          })
          return h(
            'div',
            options?.vertical
              ? { className: 'dbc-col', style: { gap: '4px', alignItems: 'stretch' } }
              : { className: 'dbc-row' },
            h(
              'div',
              {
                className: 'dbc-pick',
                style: options?.vertical ? { width: '100%' } : { flex: '1 1 200px', minWidth: 0 },
              },
              // 原生 select 不能塞标签，所以：上面一层是自绘外观（名字 + 权限标签 + 箭头），
              // 底下盖一个透明的 select 负责真正的下拉与键盘操作。
              h(
                'div',
                { className: 'dbc-pick-view' },
                h('span', { className: 'dbc-pick-name' }, current ? current.name : connections.length === 0 ? '（无连接）' : '（未选择）'),
                current && options?.showConnMode !== false ? modeBadge(current.mode, current) : null,
                h('span', { className: 'dbc-pick-caret', 'aria-hidden': 'true' }, '▾'),
              ),
              h(
                'select',
                {
                  className: 'dbc-pick-native',
                  value: connId,
                  'aria-label': '连接',
                  onChange: (e) => setConnId(e.target.value),
                },
                // 未选择时必须有一个空选项：否则 connId='' 与任何 option 都不匹配，
                // 浏览器会把第一个连接显示出来 —— 看起来像"默认替用户选了第一个"
                h('option', { value: '' }, connections.length === 0 ? '（无连接）' : '（未选择）'),
                connOptions,
              ),
            ),
            extra ?? null,
          )
        }

        // ── 连接表单：新建 / 编辑一条连接（面板唯一的编辑入口） ──
        const emptyForm = () => ({ id: '', name: '', driver: 'oracle', host: '', port: '', service: '', user: '', password: '', url: '', serverId: '', dsn: '', thickLib: '', mode: 'ro' })

        const formOf = (conn) => {
          if (!conn) return emptyForm()
          return {
            id: conn.id,
            name: conn.name ?? '',
            driver: conn.driver ?? 'oracle',
            host: conn.host ?? '',
            port: conn.port === null || conn.port === undefined ? '' : String(conn.port),
            service: conn.service ?? '',
            user: conn.user ?? '',
            password: '',
            url: conn.url ?? '',
            serverId: conn.serverId ?? '',
            dsn: conn.dsn ?? '',
            thickLib: conn.thickLib ?? '',
            mode: conn.mode ?? 'ro',
          }
        }

        /**
         * 解析 tnsnames.ora：返回 [{ alias, descriptor }]。
         * 规则与 Oracle 一致：`别名 = (DESCRIPTION=...) [= ...]`，括号可跨行，`#` 起注释。
         * 解析失败（括号不配对）就当没读到，避免把半截描述符填进连接。
         */
        const parseTnsNames = (text) => {
          const raw = String(text ?? '').replace(/^\uFEFF/, '')
          const clean = raw
            .split(/\r?\n/)
            .map((line) => line.replace(/(^|[^\\])#.*$/, '$1'))
            .join('\n')
          const list = []
          let i = 0
          const aliasRe = /([A-Za-z0-9_.$\-]+)\s*=\s*/g
          while (i < clean.length) {
            aliasRe.lastIndex = i
            const m = aliasRe.exec(clean)
            if (!m) break
            const alias = m[1]
            let p = aliasRe.lastIndex
            while (p < clean.length && /\s/.test(clean[p])) p += 1
            if (clean[p] !== '(') { i = aliasRe.lastIndex; continue }
            let depth = 0
            let j = p
            for (; j < clean.length; j += 1) {
              if (clean[j] === '(') depth += 1
              else if (clean[j] === ')') { depth -= 1; if (depth === 0) { j += 1; break } }
            }
            if (depth !== 0) break
            list.push({ alias, descriptor: clean.slice(p, j).replace(/\s+/g, ' ').trim() })
            i = j
          }
          return list
        }

        /**
         * 路径输入：文本框 + 浏览… + 清空。三处路径字段共用这一套；
         * 「浏览…」具体走什么由调用方给的回调决定（有 dsh-ui-tweaks 用应用内选择器，否则文件回落原生文件框）。
         */
        const PathField = (props) => {
          const { value, onChange, placeholder, ariaLabel, onBrowse, action } = props
          return h(
            'div',
            { className: 'dbc-pathfield' },
            h('input', {
              className: 'dbc-input dbc-mono',
              value,
              placeholder,
              spellCheck: false,
              'aria-label': ariaLabel ?? placeholder ?? '路径',
              onChange: (e) => onChange(e.target.value),
            }),
            action ?? null,
            h('button', { className: 'dbc-btn sm dbc-pathfield-pick', onClick: onBrowse }, '浏览…'),
            value
              ? h(
                  'button',
                  { className: 'dbc-iconbtn', title: '清空', 'aria-label': '清空', onClick: () => onChange('') },
                  '✕',
                )
              : null,
          )
        }

        const ConnFormView = (props) => {
          // 库种决定要填哪些字段（后端同一份表，见 KIND_SPECS）
          const kinds = status?.kinds ?? []
          const isEdit = props.initial !== null && props.initial !== undefined
          /** 草稿键：新建一条、编辑按连接 id 各一份；走 SKEY，受「界面记忆」开关控制 */
          const draftKey = SKEY('draft:' + (isEdit ? props.initial.id : 'new'))
          /** 切会话会卸载整个面板 → 填到一半的表单也得能捡回来。密码不进草稿（它只存 secrets.json）。 */
          const readDraft = () => {
            try {
              const raw = window.localStorage.getItem(draftKey)
              if (!raw) return null
              const data = JSON.parse(raw)
              if (!data || typeof data !== 'object' || typeof data.at !== 'number') return null
              if (Date.now() - data.at > 24 * 60 * 60 * 1000) return null
              return data
            } catch {
              return null
            }
          }
          const [draft] = useState(readDraft)
          const [draftHint, setDraftHint] = useState(Boolean(draft))
          const [form, setForm] = useState(() => {
            const base = formOf(props.initial)
            let seed = base
            if (!props.initial) {
              // 新建：端口直接带上当前库种的默认值，不用手填
              const first = kinds.find((k) => k.id === base.driver) ?? kinds[0] ?? { defaultPort: 1521 }
              seed = first?.defaultPort ? { ...base, port: String(first.defaultPort) } : base
            }
            if (!draft || !draft.form || typeof draft.form !== 'object') return seed
            // 只回填表单本来就有的字段；密码不回填
            const merged = { ...seed }
            for (const key of Object.keys(seed)) {
              const saved = draft.form[key]
              if (key !== 'password' && (typeof saved === 'string' || typeof saved === 'number')) merged[key] = saved
            }
            return merged
          })
          const patch = (part) => {
            setFormError('')
            setForm((prev) => ({ ...prev, ...part }))
          }
          /** 清掉草稿后别再把它写回来（保存 / 取消会触发卸载，卸载时还有一次补写） */
          const draftOff = useRef(false)
          const clearDraft = (stopSaving) => {
            // 手动清空（stopSaving=false）后继续编辑仍要能存；保存/取消才彻底停写
            draftOff.current = stopSaving !== false
            try {
              window.localStorage.removeItem(draftKey)
            } catch {
              // localStorage 不可用就算了
            }
          }
          /** 表单一行：左边标签（必填带红星），右边控件。 */
          const field = (label, control, required) =>
            h(
              'div',
              { className: 'dbc-field' },
              h(
                'span',
                { className: 'dbc-flabel' },
                label,
                required ? h('span', { className: 'dbc-fstar', 'aria-hidden': 'true' }, '*') : null,
              ),
              control,
            )
          // 编辑已有连接时把已保存的密码取回来填上（input type=password，显示为圆点）
          useEffect(() => {
            const id = props.initial?.id
            if (!id) return
            let alive = true
            callApi('/secret', { id }, workspace)
              .then((res) => {
                if (alive && res && res.ok && typeof res.password === 'string') patch({ password: res.password })
              })
              .catch(() => {})
            return () => { alive = false }
          }, [props.initial?.id, workspace])
          // TNS：路径选择器挑 tnsnames.ora（dsh-ui-tweaks），内容由宿主读完就解析，
          // 选中别名后把整段 DESCRIPTION 填进 DSN（不落盘、不走宿主）
          const [tnsList, setTnsList] = useState([])
          const [tnsAlias, setTnsAlias] = useState(() => (draft && typeof draft.tnsAlias === 'string' ? draft.tnsAlias : ''))
          const [tnsMsg, setTnsMsg] = useState('')
          /** tnsnames.ora 的路径（浏览选中时尽量取绝对路径，手填也认） */
          const [tnsPath, setTnsPath] = useState(() => (draft && typeof draft.tnsPath === 'string' ? draft.tnsPath : ''))
          /** 宿主扫出来的 Instant Client 目录，给下拉直接选 */
          const [clientDirs, setClientDirs] = useState([])
          // 表单自己的报错：挂在卡片里，不冒到面板顶端。
          // （用面板的 setError 会触发父级重渲染，而表单组件是父级里定义的 → 会整体重挂、输入被清空）
          const [formError, setFormError] = useState('')
          const [testBusy, setTestBusy] = useState(false)
          /** 测试连接结果：{kind:'ok'|'error', text} */
          const [testMsg, setTestMsg] = useState(null)
          /** 用表单当前值探活（不保存、不落脚本） */
          const testConnection = async () => {
            setTestBusy(true)
            setTestMsg(null)
            try {
              const res = await callApi(
                '/test',
                {
                  draft: true,
                  // 编辑已有连接时带上 id：宿主若是旧版本（还没有 draft 探活），至少能测已存的那条
                  id: isEdit ? props.initial?.id : '',
                  driver: form.driver,
                  host: form.host.trim(),
                  port: form.port.trim(),
                  service: form.service.trim(),
                  user: form.user.trim(),
                  password: form.password,
                  dsn: form.dsn.trim(),
                  thickLib: form.thickLib.trim(),
                  url: form.url.trim(),
                  serverId: form.serverId.trim(),
                },
                workspace,
              )
              if (res && res.ok) {
                setTestMsg({ kind: 'ok', text: '连接成功' + (typeof res.ms === 'number' ? '（' + res.ms + ' ms）' : '') + (res.probe ? ' · ' + res.probe : '') })
              } else if (res && res.code === 'NOT_FOUND') {
                setTestMsg({
                  kind: 'error',
                  text: '宿主还是旧版本，不支持「用未保存的参数测试」。完全退出 DSH 再启动后可用',
                })
              } else {
                const text = (res && res.error) || '连接失败'
                setTestMsg({ kind: 'error', text })
                // 旧库要切 thick 模式：直接带到能填 Instant Client 的页签，不然提示等于没说
                if (/Instant Client|thin 模式|DPY-3010/.test(text)) setFormTab('custom')
              }
            } catch (e) {
              setTestMsg({ kind: 'error', text: e instanceof Error ? e.message : String(e) })
            } finally {
              setTestBusy(false)
            }
          }
          /** Oracle 这类支持 DSN 的库种：基本 / TNS / 自定义 三页（仿 DBeaver） */
          const [formTab, setFormTab] = useState(() => {
            // 用户正在编辑的草稿页签优先（tns / custom 都会带着自己的输入状态）
            if (draft && (draft.formTab === 'tns' || draft.formTab === 'custom')) return draft.formTab
            const kindSpec = (status?.kinds ?? []).find((k) => k.id === form.driver) ?? null
            const canDsn = !kindSpec || (kindSpec.fields ?? []).includes('dsn')
            const dsn = String(form.dsn ?? '').trim()
            const basicAddr = String(form.host ?? '').trim() !== '' || String(form.service ?? '').trim() !== ''
            // 已保存的连接带 DSN：数据都在「自定义」页；旧版默认落 basic 的草稿（host/service 还空着）也回这里
            if (isEdit && canDsn && dsn !== '' && (!draft || draft.formTab !== 'basic' || !basicAddr)) return 'custom'
            return 'basic'
          })
          /** 边填边存（去抖 400ms）；卸载时再补写一次——切会话/关面板，最后几个字也不丢。
              必须放在 formTab 之后：useEffect 的依赖数组是渲染期求值的。 */
          const draftTimer = useRef(null)
          useEffect(() => {
            const flush = () => {
              if (draftOff.current) return
              try {
                const safe = { ...form }
                delete safe.password
                window.localStorage.setItem(draftKey, JSON.stringify({ form: safe, formTab, tnsPath, tnsAlias, at: Date.now() }))
              } catch {
                // localStorage 不可用就算了
              }
            }
            if (draftTimer.current) clearTimeout(draftTimer.current)
            draftTimer.current = setTimeout(flush, 400)
            return () => {
              if (draftTimer.current) clearTimeout(draftTimer.current)
              flush()
            }
          }, [form, formTab, tnsPath, tnsAlias, draftKey])
          const [kindOpen, setKindOpen] = useState(false)
          /** 解析一段 tnsnames.ora 文本，给出别名列表。 */
          const applyTnsText = (text, label) => {
            const list = parseTnsNames(text)
            setTnsList(list)
            setTnsMsg(label + '：' + (list.length > 0 ? '读到 ' + list.length + ' 个别名，选一个' : '没有解析到别名'))
          }
          /** 读取指定路径的 tnsnames.ora（手填路径或浏览选完都走这里，由宿主读文件）。 */
          const readTnsPath = async (targetArg) => {
            const target = String(targetArg ?? tnsPath).trim()
            if (target === '') return
            setTnsMsg('读取中…')
            try {
              const res = await callApi('/read-text', { path: target }, workspace)
              if (res && res.ok) applyTnsText(res.text, target)
              else setTnsMsg((res && res.error) || '读取失败')
            } catch (e) {
              setTnsMsg(e instanceof Error ? e.message : String(e))
            }
          }
          // 打开表单时问一下宿主：本机装了哪些 Instant Client，能选就别让人手填
          useEffect(() => {
            let alive = true
            callApi('/oracle-clients', undefined, workspace)
              .then((res) => {
                if (!alive || !res || !res.ok) return
                const dirs = Array.isArray(res.dirs) ? res.dirs : []
                setClientDirs(dirs)
                // 只有一个候选就直接带进表单，省得手选；连接自己已经填过的值不覆盖
                if (dirs.length === 1) {
                  setForm((prev) => {
                    if (prev.driver !== 'oracle') return prev
                    if (typeof prev.thickLib === 'string' && prev.thickLib.trim() !== '') return prev
                    return { ...prev, thickLib: dirs[0] }
                  })
                }
              })
              .catch(() => {})
            return () => {
              alive = false
            }
          }, [workspace])
          /** 目录选择器由 @nimoxie/dsh-ui-tweaks 提供（window.__DSHUIW_PICK__）。
              选文件不走它：浏览器原生文件框就能选，内容也能直接读——不需要绝对路径。 */
          const pickPath = (options) => {
            const picker = typeof window !== 'undefined' ? window.__DSHUIW_PICK__ : null
            if (typeof picker !== 'function') {
              setFormError(options.missing || '目录选择需要 @nimoxie/dsh-ui-tweaks ≥0.4.0（装好并重启一次）')
              return
            }
            setFormError('')
            picker(options)
              .then((picked) => {
                if (picked) options.onPick(picked)
              })
              .catch(() => {})
          }
          /** 兜底用的原生文件框：选中后浏览器直接读文本，不经过宿主，也不需要绝对路径 */
          const tnsFileRef = useRef(null)
          const onPickTnsFile = async (event) => {
            const file = event.target.files && event.target.files[0]
            event.target.value = ''
            if (!file) return
            try {
              applyTnsText(await file.text(), file.name)
              // 内容是浏览器读的，输入框里的旧路径不再代表来源，清掉免得误导
              setTnsPath('')
            } catch (err) {
              setTnsMsg('读取失败：' + (err instanceof Error ? err.message : String(err)))
            }
          }
          /** tnsnames.ora 那一行：路径输入 + 别名下拉 + 提示（TNS 页与「自定义」页共用一份状态）。
              「浏览…」优先用 dsh-ui-tweaks 的应用内选择器（能按扩展名过滤、记上次目录）；
              没装它时才退回浏览器原生文件框——选文件本来就不需要绝对路径，内容浏览器自己能读。 */
          const tnsRow = (placeholder, wrapperClass) =>
            h(
              'div',
              { className: 'dbc-col ' + wrapperClass, style: { gap: '6px' } },
              h('input', {
                type: 'file',
                accept: '.ora,.txt',
                ref: tnsFileRef,
                style: { display: 'none' },
                onChange: onPickTnsFile,
              }),
              PathField({
                value: tnsPath,
                onChange: setTnsPath,
                placeholder,
                ariaLabel: 'tnsnames.ora 路径',
                onBrowse: () => {
                  const picker = typeof window !== 'undefined' ? window.__DSHUIW_PICK__ : null
                  if (typeof picker === 'function') {
                    pickPath({
                      mode: 'file',
                      accepts: ['.ora', '.txt'],
                      start: tnsPath,
                      title: '选择 tnsnames.ora',
                      onPick: (full) => {
                        setTnsPath(full)
                        readTnsPath(full)
                      },
                    })
                  } else if (tnsFileRef.current) {
                    tnsFileRef.current.click()
                  }
                },
                action:
                  tnsPath.trim() === ''
                    ? null
                    : h('button', { className: 'dbc-btn sm', style: { flex: 'none' }, onClick: () => readTnsPath() }, '读取'),
              }),
              tnsList.length > 0
                ? h(
                    'select',
                    {
                      className: 'dbc-select',
                      'aria-label': 'TNS 别名',
                      value: tnsAlias,
                      onChange: (e) => {
                        const alias = e.target.value
                        setTnsAlias(alias)
                        const hit = tnsList.find((item) => item.alias === alias)
                        if (hit) patch({ dsn: hit.descriptor })
                      },
                    },
                    h('option', { value: '' }, '选择别名…'),
                    tnsList.map((item) => h('option', { key: item.alias, value: item.alias }, item.alias)),
                  )
                : null,
              tnsMsg ? h('div', { className: 'dbc-muted' }, tnsMsg) : null,
            )

          /** Instant Client 目录：路径输入 + 本机检测到的目录下拉（宿主扫 PATH / 常见安装位置）。 */
          const clientRow = () =>
            h(
              'div',
              { className: 'dbc-col', style: { gap: '6px' } },
              PathField({
                value: form.thickLib,
                onChange: (next) => patch({ thickLib: next }),
                placeholder: 'Instant Client 目录（thick 模式）',
                ariaLabel: 'Instant Client 路径',
                onBrowse: () =>
                  pickPath({
                    mode: 'dir',
                    start: form.thickLib,
                    title: '选择 Instant Client 目录',
                    missing: '目录选择需要 @nimoxie/dsh-ui-tweaks ≥0.4.0；也可以直接粘贴路径，或从下面的自动检测里选',
                    onPick: (next) => patch({ thickLib: next }),
                  }),
              }),
              clientDirs.length > 0
                ? h(
                    'select',
                    {
                      className: 'dbc-select',
                      'aria-label': '本机检测到的 Instant Client 目录',
                      value: '',
                      onChange: (e) => {
                        if (e.target.value !== '') {
                          patch({ thickLib: e.target.value })
                        }
                      },
                    },
                    h('option', { value: '' }, '已检测到 ' + clientDirs.length + ' 个目录，点这里自动填入'),
                    clientDirs.map((dir) => h('option', { key: dir, value: dir }, dir)),
                  )
                : null,
              h(
                'div',
                { className: 'dbc-muted' },
                'Oracle 11.2 及更早不支持 thin 模式：装 Instant Client（Basic 包，解压即用）后选解压目录',
              ),
            )

          const spec = kinds.find((k) => k.id === form.driver) ?? null
          const has = (name) => !spec || (spec.fields ?? []).includes(name)
          const serviceLabel = spec?.serviceLabel ?? '服务名 / 库名'
          /** 切换库种：端口没被手改过（空或还是旧库种默认值）就换成新库种的默认端口。 */
          const pickKind = (next) => {
            const nextSpec = kinds.find((k) => k.id === next)
            const current = String(form.port).trim()
            const untouched = current === '' || String(spec?.defaultPort ?? '') === current
            patch({ driver: next, ...(untouched && nextSpec?.defaultPort ? { port: String(nextSpec.defaultPort) } : {}) })
          }
          const save = async () => {
            // 连接 id = 脚本文件名 + 全局唯一键；没填就按连接名生成一个（编辑时不允许改）
            let connId = String(form.id).trim()
            if (connId === '' && !isEdit) {
              connId = String(form.name).trim().replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '')
              if (connId === '') connId = form.driver + '_' + Date.now().toString(36)
            }
            if (connId === '') return setFormError('连接 id 不能为空')
            // 必填校验：按库种声明的字段判断，缺什么直接说清楚，别等连接测试时才报错。
            // 填了 DSN（手工粘的描述符 / TNS 别名选出来的）时，主机/端口/服务名都可不填。
            const blank = (name) => String(form[name] ?? '').trim() === ''
            const hasDsn = String(form.dsn ?? '').trim() !== ''
            const missing = []
            // TNS / 自定义页签：先把 DSN 取到，再谈主机端口（这两页本来就不显示它们）
            if (has('dsn') && !hasDsn && formTab === 'tns') {
              return setFormError('请先在 TNS 页签里选一个别名（或切到「自定义」直接填 DSN）')
            }
            if (has('dsn') && !hasDsn && formTab === 'custom') {
              return setFormError('「自定义」页签需要填 DSN 描述符')
            }
            if (has('host') && blank('host') && !hasDsn) missing.push('主机')
            if (has('port') && blank('port') && !hasDsn) missing.push('端口')
            if (has('service') && blank('service') && !hasDsn) missing.push(serviceLabel)
            if (has('user') && blank('user')) missing.push('用户名')
            if (has('url') && blank('url')) missing.push('接口地址')
            if (missing.length > 0) return setFormError('必填项没填：' + missing.join('、'))
            setSaveBusy(true)
            setFormError('')
            try {
              const body = {
                id: connId,
                groupId: props.groupId ?? '',
                name: form.name.trim() === '' ? connId : form.name.trim(),
                driver: form.driver,
              }
              if (form.password !== '') body.password = form.password
              // 只提交当前库种用得到的字段（后端也会按库种再过滤一次）
              const put = (name, value) => {
                if (has(name) && String(value).trim() !== '') body[name] = value
              }
              put('url', form.url.trim())
              put('serverId', form.serverId.trim())
              put('host', form.host.trim())
              if (has('port') && form.port.trim() !== '') body.port = Number(form.port.trim())
              put('service', form.service.trim())
              put('user', form.user.trim())
              put('dsn', form.dsn.trim())
              put('thickLib', form.thickLib.trim())
              const res = await callApi('/connections', body, workspace)
              if (!res.ok) {
                setFormError(res.error ?? '保存失败')
                return
              }
              const savedId = res.connection?.id ?? form.id
              // 权限单独存（modes.json），保存连接后再同步一次
              if (savedId && form.mode) await callApi('/mode', { id: savedId, mode: form.mode }, workspace)
              clearDraft()
              setNotice('已保存连接 ' + savedId + '（密码写 secrets.json，不入脚本）')
              setEditing(null)
              await refresh()
            } catch (e) {
              setFormError(e instanceof Error ? e.message : String(e))
            } finally {
              setSaveBusy(false)
            }
          }
          return h(
            'div',
            { className: 'dbc-card', 'data-conn-tab': has('dsn') ? formTab : 'basic' },
            h('strong', null, isEdit ? '编辑连接 · ' + props.initial.id : '新建连接'),
            draftHint
              ? h(
                  'div',
                  { className: 'dbc-notice' },
                  h('span', { className: 'dbc-notice-text' }, '已恢复上次没保存的草稿（密码不存）'),
                  h(
                    'button',
                    { className: 'dbc-notice-x', title: '清空草稿', onClick: () => { clearDraft(false); setDraftHint(false) } },
                    '✕',
                  ),
                )
              : null,
            formError
              ? h(
                  'div',
                  { className: 'dbc-notice error' },
                  h('span', { className: 'dbc-notice-text' }, formError),
                  h('button', { className: 'dbc-notice-x', title: '关闭', 'aria-label': '关闭', onClick: () => setFormError('') }, '✕'),
                )
              : null,
            h(
              'div',
              // 库种 / 连接名 / 连接 ID：跟连接方式无关，任何页签都显示
              { className: 'dbc-row dbc-formgrid' },
              field('库种', h(
                'div',
                { className: 'dbc-kinds' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dbc-select dbc-kinds-btn',
                    title: '选择数据库类型',
                    onClick: () => setKindOpen(!kindOpen),
                  },
                  h(ConnIcon, { kind: form.driver, size: 16 }),
                  h('span', { className: 'dbc-kinds-name' }, kindLabel(form.driver)),
                  h('span', { className: 'dbc-pick-caret', 'aria-hidden': 'true' }, '▾'),
                ),
                kindOpen
                  ? h('div', { className: 'dbc-kinds-backdrop', onClick: () => setKindOpen(false) })
                  : null,
                kindOpen
                  ? h(
                      'div',
                      { className: 'dbc-kinds-menu' },
                      (kinds.length > 0 ? kinds : []).map((k) =>
                        h(
                          'button',
                          {
                            key: k.id,
                            type: 'button',
                            className: 'dbc-kinds-item' + (form.driver === k.id ? ' active' : ''),
                            onClick: () => {
                              pickKind(k.id)
                              setKindOpen(false)
                            },
                          },
                          h(ConnIcon, { kind: k.id, size: 16 }),
                          h('span', null, k.label),
                        ),
                      ),
                    )
                  : null,
                h(
                'select',
                { className: 'dbc-select', value: form.driver, 'aria-label': '库种', style: { display: 'none' }, onChange: (e) => pickKind(e.target.value) },
                (kinds.length > 0
  ? kinds
  : [
      { id: 'oracle', label: 'Oracle', defaultPort: 1521, serviceLabel: '服务名', fields: ['host', 'port', 'service', 'user', 'password', 'dsn', 'thickLib'] },
      { id: 'postgres', label: 'PostgreSQL', defaultPort: 5432, serviceLabel: '数据库名', fields: ['host', 'port', 'service', 'user', 'password'] },
      { id: 'mysql', label: 'MySQL', defaultPort: 3306, serviceLabel: '数据库名', fields: ['host', 'port', 'service', 'user', 'password'] },
      { id: 'mariadb', label: 'MariaDB', defaultPort: 3306, serviceLabel: '数据库名', fields: ['host', 'port', 'service', 'user', 'password'] },
      { id: 'dm', label: '达梦 DM', defaultPort: 5236, serviceLabel: null, fields: ['host', 'port', 'user', 'password'] },
    ]).map((k) =>
                  h('option', { key: k.id, value: k.id }, k.label),
                ),
              ))),
              field('连接名', h('input', { className: 'dbc-input', placeholder: '可留空', 'aria-label': '连接名', value: form.name, onChange: (e) => patch({ name: e.target.value }) })),
              field('连接 ID', h('input', {
                className: 'dbc-input',
                placeholder: '可留空，自动生成',
                'aria-label': '连接 id',
                value: form.id,
                disabled: isEdit,
                onChange: (e) => patch({ id: e.target.value }),
              })),
            ),
            // 基本 / TNS / 自定义：只对支持 DSN 的库种显示
            has('dsn')
              ? h(
                  'div',
                  { className: 'dbc-formtabs' },
                  [['basic', '基本'], ['tns', 'TNS'], ['custom', '自定义']].map(([id, label]) =>
                    h(
                      'button',
                      {
                        key: id,
                        type: 'button',
                        className: formTab === id ? 'active' : '',
                        onClick: () => setFormTab(id),
                      },
                      label,
                    ),
                  ),
                )
              : null,
            has('url')
              ? h(
                  'div',
                  { className: 'dbc-row dbc-formgrid tab-basic' },
                  field('接口地址', h('input', { className: 'dbc-input', placeholder: 'http://…', 'aria-label': '接口地址', value: form.url, onChange: (e) => patch({ url: e.target.value }) }), true),
                  field('serverId', h('input', { className: 'dbc-input', placeholder: '可留空', 'aria-label': 'serverId', value: form.serverId, onChange: (e) => patch({ serverId: e.target.value }) })),
                )
              : h(
                  'div',
                  { className: 'dbc-col' },
                  has('host') || has('port') || has('service')
                    ? h(
                        'div',
                        // 只属于「基本」方式：TNS / 自定义 由 DSN 决定地址
                        { className: 'dbc-row dbc-formgrid tab-basic' },
                        has('host')
                          ? field('主机', h('input', { className: 'dbc-input', placeholder: '主机', 'aria-label': '主机（必填）', value: form.host, onChange: (e) => patch({ host: e.target.value }) }), true)
                          : null,
                        has('port')
                          ? field('端口', h('input', { className: 'dbc-input', placeholder: spec?.defaultPort ? '默认 ' + spec.defaultPort : '端口', 'aria-label': '端口（必填）', value: form.port, onChange: (e) => patch({ port: e.target.value }) }), true)
                          : null,
                        has('service')
                          ? field('服务名', h('input', { className: 'dbc-input', placeholder: serviceLabel, 'aria-label': serviceLabel + '（必填）', value: form.service, onChange: (e) => patch({ service: e.target.value }) }), true)
                          : null,
                      )
                    : null,
                  h(
                    'div',
                    // 用户名/密码与连接方式无关：TNS 只提供网络描述符，登录仍然要账号
                    { className: 'dbc-row dbc-formgrid tab-all' },
                    has('user')
                      ? field('用户名', h('input', { className: 'dbc-input', placeholder: '用户名', 'aria-label': '用户名（必填）', value: form.user, onChange: (e) => patch({ user: e.target.value }) }), true)
                      : null,
                    field('密码', h('input', {
                      className: 'dbc-input',
                      type: 'password',
                      autoComplete: 'new-password',
                      placeholder: '密码',
                      'aria-label': '密码（必填）',
                      value: form.password,
                      onChange: (e) => patch({ password: e.target.value }),
                    }), true),
                  ),
                ),
            // Agent 权限：和其他字段同一套排布（左标签 + 右下拉）
            h(
              'div',
              { className: 'dbc-row dbc-formgrid' },
              field(
                '权限',
                h(
                  'select',
                  {
                    className: 'dbc-select',
                    value: form.mode,
                    'aria-label': 'Agent 权限',
                    title: '模型通过 DbConsole 对这条连接的写入权限。默认只读；写需审批 = 每次在对话里问你',
                    onChange: (e) => patch({ mode: e.target.value }),
                  },
                  h('option', { value: 'ro' }, '只读'),
                  h('option', { value: 'confirm' }, '写需审批'),
                  h('option', { value: 'rw' }, '允许写入'),
                ),
              ),
              // 连接级常驻覆盖：只在编辑已有连接时出现（新建时 id 还是空的）
              form.id
                ? field(
                    '常驻',
                    h(
                      'select',
                      {
                        className: 'dbc-select',
                        value: keepAliveOverrides[form.id] ?? 'auto',
                        'aria-label': '常驻连接',
                        title: '只读查询是否复用连接：跟随自动（5 分钟内 ≥5 次才开）/ 强制常驻 / 禁止常驻',
                        onChange: (e) => saveKeepAliveOverride(form.id, e.target.value),
                      },
                      h('option', { value: 'auto' }, '跟随自动'),
                      h('option', { value: 'always' }, '强制常驻'),
                      h('option', { value: 'never' }, '禁止常驻'),
                    ),
                  )
                : null,
            ),
            has('dsn') || has('thickLib')
              ? h(
                  'div',
                  { className: 'dbc-adv' },
                  h('div', { className: 'dbc-advtitle' }, '高级（可留空）'),
                  // TNS 页：路径输入 + 别名下拉（和「自定义」页共用同一份状态）
                  has('dsn') ? tnsRow('tnsnames.ora 路径', 'tab-tns') : null,
                  // 自定义页：DSN 描述符 + 从 tnsnames.ora 导入 + Instant Client 目录
                  has('dsn') || has('thickLib')
                    ? h(
                        'div',
                        { className: 'dbc-col tab-custom', style: { gap: '8px' } },
                        has('dsn')
                          ? h('textarea', {
                              className: 'dbc-input dbc-mono',
                              rows: 3,
                              placeholder: 'DSN：整段描述符，或选 tnsnames.ora 里的别名自动填入',
                              'aria-label': 'DSN',
                              value: form.dsn,
                              onChange: (e) => patch({ dsn: e.target.value }),
                            })
                          : null,
                        has('dsn') ? tnsRow('从 tnsnames.ora 导入（可选）', '') : null,
                        has('thickLib') ? clientRow() : null,
                      )
                    : null,
                )
              : null,
            testMsg
              ? h(
                  'div',
                  { className: 'dbc-notice ' + (testMsg.kind === 'ok' ? 'ok' : 'error') },
                  h('span', { className: 'dbc-notice-text' }, testMsg.text),
                )
              : null,
            h(
              'div',
              { className: 'dbc-row' },
              h(
                'button',
                {
                  className: 'dbc-btn',
                  title: '用当前填写的参数试连一次（不保存，也不落脚本）',
                  disabled: testBusy || saveBusy,
                  onClick: testConnection,
                },
                testBusy ? '测试中…' : '测试连接',
              ),
              h('button', { className: 'dbc-btn primary', onClick: save, disabled: saveBusy }, saveBusy ? '保存中…' : '保存'),
              h('button', { className: 'dbc-btn', onClick: () => { clearDraft(); props.onCancel() } }, '取消'),
            ),
          )
        }

        // ── 连接管理：经典树控件（分组可嵌套、可拖动；连接 = 独立脚本） ──
        // 编辑统一走表单（见 ConnFormView）；面板不再提供「打开脚本」入口，
        // 脚本仍在磁盘上可手动改，解析失败的脚本会以「无法解析」条目显示（可删除）。

        /**
         * 新建/重命名分组：走面板内联输入条。
         * 不用 window.prompt —— 侧边栏 WebView 里可能被拦掉，点了会像「没反应」。
         */
        const addGroup = useCallback((parentId) => {
          setGroupEdit({ mode: 'add', parentId: parentId ?? '', groupId: '', name: '', busy: false })
        }, [])

        const renameGroup = useCallback((group) => {
          setGroupEdit({ mode: 'rename', parentId: '', groupId: group.id, name: group.name, busy: false })
        }, [])

        const cancelGroupEdit = useCallback(() => setGroupEdit(null), [])

        const submitGroupEdit = useCallback(async () => {
          const draft = groupEdit
          if (!draft) return
          const name = String(draft.name ?? '').trim()
          if (name === '') return setError('分组名不能为空')
          setGroupEdit({ ...draft, busy: true })
          const res = draft.mode === 'add'
            ? await treeAction('add-group', { name, parentId: draft.parentId })
            : await treeAction('rename-group', { groupId: draft.groupId, name })
          if (!res) {
            setGroupEdit((prev) => (prev ? { ...prev, busy: false } : prev))
            return
          }
          if (draft.mode === 'add' && res.created) {
            setCollapsed((prev) => ({ ...prev, [res.created]: false }))
            setNotice('已新建分组「' + name + '」')
          } else if (draft.mode === 'rename') {
            setNotice('分组已改名为「' + name + '」')
          }
          setGroupEdit(null)
        }, [groupEdit, treeAction])

        /** 删除分组：确认条上给两个出口（保留连接 / 连脚本一起删）。 */
        const deleteGroup = useCallback(
          (group) => {
            const count = countGroupConnections(group)
            askConfirm({
              title: '删除分组「' + group.name + '」',
              desc: count > 0 ? '组内 ' + count + ' 个连接' : '空分组',
              confirmLabel: count > 0 ? '只删分组' : '删除',
              extraLabel: count > 0 ? '连脚本一起删' : null,
              extraRun: async () => {
                await treeAction('delete-group', { groupId: group.id, deleteConnections: true })
                setNotice('已删除分组「' + group.name + '」及其连接脚本')
              },
              run: async () => {
                await treeAction('delete-group', { groupId: group.id, deleteConnections: false })
                setNotice('已删除分组「' + group.name + '」，连接退回未分组')
              },
            })
          },
          [askConfirm, treeAction],
        )

        /**
         * 拖动经过某一行：按鼠标在上半/下半选中「上落点」或「下落点」。
         * 两个落点由调用方算好（含 rowRef / groupId / beforeId），
         * 这样插入线画在哪、松手就插在哪，不会出现「线在中间却落到最底下」。
         */
        const dragOverRow = (e, upper, lower) => {
          e.preventDefault()
          e.stopPropagation()
          if (!dragRef.current) return
          const box = e.currentTarget.getBoundingClientRect()
          const ratio = box.height > 0 ? (e.clientY - box.top) / box.height : 0.5
          setDropAt(ratio < 0.5 ? upper : lower)
        }

        /** 松手落位：直接使用落点里算好的 beforeId（插入线画在哪，就插在哪）。 */
        const dropOn = useCallback(
          async () => {
            const dragging = dragRef.current
            const target = dropAt
            dragRef.current = null
            setDrag(null)
            setDropAt(null)
            if (!dragging || !target) return

            const groupId = target.groupId ?? ''
            const beforeId = target.beforeId ?? ''

            if (dragging.kind === 'group') {
              if (dragging.id && dragging.id === groupId) return
              // 分组只在「同级插入」时用 beforeId；放进别的分组时追加即可
              const res = await treeAction('move-group', {
                groupId: dragging.id,
                parentId: groupId,
                beforeId: target.pos === 'before' ? beforeId : '',
              })
              if (res) setNotice('已移动分组「' + (dragging.name ?? dragging.id) + '」')
            } else {
              const res = await treeAction('move-connection', { connId: dragging.id, groupId, beforeId })
              if (res) setNotice('已移动连接「' + (dragging.name ?? dragging.id) + '」')
            }
          },
          [dropAt, treeAction],
        )

        const connectionsPage = () => {
          if (editing) {
            return h(ConnFormView, {
              initial: editing.conn ?? null,
              // 新建：落到调用方给的分组（选中分组 / 选中连接的父分组）；编辑：不移动分组
              groupId: editing.conn ? '' : (editing.groupId ?? ''),
              onCancel: () => setEditing(null),
            })
          }
          const groups = tree?.groups ?? []
          const ungrouped = tree?.connections ?? []
          const total = tree?.connections?.length ?? connections.length

          /** 某个连接所在的最内层分组 id（没分组返回 ''）。 */
          const ownerOf = (id) => {
            const walk = (list) => {
              for (const g of list ?? []) {
                if ((g.connections ?? []).some((c) => c.id === id)) return g.id
                const hit = walk(g.children ?? [])
                if (hit !== '') return hit
              }
              return ''
            }
            return walk(groups)
          }
          /**
           * 新建连接/分组的落点：
           *   手动选中的分组优先；否则跟随当前选中的连接，落到它最近的父分组；
           *   都没有就是顶层。
           */
          const createTarget = selectedGroup || (connId ? ownerOf(connId) : '')

          /** 新建/改名分组的内联输入条（放在工具条下方，最显眼）。 */
          const groupEditBar = groupEdit
            ? h(
                'div',
                { className: 'dbc-groupedit' },
                h('span', { className: 'dbc-tlabel', style: { flex: 'none', fontWeight: 600 } },
                  groupEdit.mode === 'add'
                    ? (groupEdit.parentId ? '新建子分组' : '新建分组')
                    : '分组改名'),
                h('input', {
                  className: 'dbc-input sm',
                  autoFocus: true,
                  placeholder: '输入分组名，回车确定',
                  'aria-label': '分组名',
                  value: groupEdit.name,
                  onChange: (e) => setGroupEdit((prev) => ({ ...prev, name: e.target.value })),
                  onKeyDown: (e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      submitGroupEdit()
                    } else if (e.key === 'Escape') {
                      e.preventDefault()
                      cancelGroupEdit()
                    }
                  },
                }),
                h('button', { className: 'dbc-btn sm primary', disabled: groupEdit.busy, onClick: submitGroupEdit }, groupEdit.busy ? '…' : '确定'),
                h('button', { className: 'dbc-btn sm', onClick: cancelGroupEdit }, '取消'),
                groupEdit.parentId
                  ? h('span', { className: 'dbc-muted', style: { fontSize: '11px' } },
                      '将放在「' + (findGroupName(groups, groupEdit.parentId) ?? '该分组') + '」里')
                  : null,
              )
            : null

          /** 分组行（文件夹图标 + 三角 + 计数；可拖动、可折叠）。 */
          const groupNode = (group, depth) => {
            // 记录父级：往「分组行上方」插入时要归到它的父层
            groupParentRefs.current[group.id] = group.parentId ?? ''
            // 放进该分组 = 插到组内第一条连接之前（没有连接就是组内第一个位置）
            const firstConn = (group.connections ?? [])[0]?.id
            return (
            h(
              'div',
              { key: group.id, className: 'dbc-tnode' },
              h(
                'div',
                {
                  className: 'dbc-trow dbc-tgroup'
                    + (selectedGroup === group.id ? ' active' : '')
                    + (drag?.kind === 'group' && drag.id === group.id ? ' dragging' : '')
                    + (dropAt?.rowRef === 'g:' + group.id && dropAt.pos === 'before' ? ' drop-before' : '')
                    + (dropAt?.rowRef === 'g:' + group.id && dropAt.pos === 'after' ? ' drop-into' : ''),
                  style: { paddingLeft: 4 + depth * 14 + 'px' },
                  draggable: true,
                  // 行点击 = 选中分组（同时清掉连接选中，两者互斥）；展开/折叠交给左侧三角
                  onClick: (e) => {
                    e.stopPropagation()
                    setConnId('')
                    setSelectedGroup((prev) => (prev === group.id ? '' : group.id))
                  },
                  onDragStart: (e) => {
                    e.stopPropagation()
                    const payload = { kind: 'group', id: group.id, name: group.name }
                    dragRef.current = payload
                    setDrag(payload)
                    // 必须写 dataTransfer：某些 WebView 不写会直接取消拖拽
                    try {
                      e.dataTransfer.setData('text/plain', 'dbc-group:' + group.id)
                      e.dataTransfer.effectAllowed = 'move'
                    } catch {
                      // 忽略
                    }
                  },
                  onDragEnd: () => {
                    dragRef.current = null
                    setDrag(null)
                    setDropAt(null)
                  },
                  onDragOver: (e) =>
                    dragOverRow(
                      e,
                      // 上半：插到这个分组前面（同级，归属它的父层）
                      { rowRef: 'g:' + group.id, pos: 'before', groupId: groupParentRefs.current[group.id] ?? '', beforeId: group.id },
                      // 下半：放进这个分组（插到组内第一条之前）
                      { rowRef: 'g:' + group.id, pos: 'after', groupId: group.id, beforeId: firstConn ? 'c:' + firstConn : '' },
                    ),
                  onDragLeave: () => setDropAt((prev) => (prev?.rowRef === 'g:' + group.id ? null : prev)),
                  onDrop: (e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    dropOn()
                  },
                },
                h(
                  'button',
                  {
                    className: 'dbc-tarrow' + (collapsed[group.id] ? '' : ' open'),
                    title: collapsed[group.id] ? '展开分组' : '折叠分组',
                    'aria-label': collapsed[group.id] ? '展开分组' : '折叠分组',
                    onClick: (e) => {
                      e.stopPropagation()
                      toggleCollapse(group.id)
                    },
                  },
                  h(CaretIcon, null),
                ),
                h('span', { className: 'dbc-ticon folder' }, h(FolderIcon, null)),
                h('span', { className: 'dbc-tlabel' }, group.name),
                h('span', { className: 'dbc-tcount' }, String(countGroupConnections(group))),
                h('span', { className: 'dbc-tspacer' }),
                h(
                  'div',
                  { className: 'dbc-tacts' },
                  h(
                    'button',
                    {
                      className: 'dbc-iconbtn',
                      title: '重命名分组',
                      'aria-label': '重命名分组',
                      onClick: (e) => { e.stopPropagation(); renameGroup(group) },
                    },
                    h('span', { className: 'dbc-flip', 'aria-hidden': 'true' }, '✎'),
                  ),
                  h(
                    'button',
                    {
                      className: 'dbc-iconbtn danger',
                      title: '删除分组（可选只删分组或连连接一起删）',
                      'aria-label': '删除分组',
                      onClick: (e) => { e.stopPropagation(); deleteGroup(group) },
                    },
                    h(
                    'svg',
                    { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
                    h('path', { d: 'M4 7h16' }),
                    h('path', { d: 'M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2' }),
                    h('path', { d: 'M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12' }),
                    h('path', { d: 'M10 11v6M14 11v6' }),
                  ),
                  ),
                ),
              ),
              collapsed[group.id]
                ? null
                : h(
                    'div',
                    { className: 'dbc-tkids' },
                    (group.children ?? []).map((child) => groupNode(child, depth + 1)),
                    (group.connections ?? []).map((conn, i, list) => connNode(conn, depth + 1, group.id, list[i + 1]?.id ?? '')),
                    (group.children ?? []).length === 0 && (group.connections ?? []).length === 0
                      ? h('div', { className: 'dbc-tempty', style: { paddingLeft: 4 + (depth + 1) * 14 + 'px' } }, '（空分组，把连接拖进来）')
                      : null,
                  ),
            )
            )
          }

          /** 测试连接按钮的图标：空闲是链接，测试中转圈，出结果是 ✓ / ✗。 */
          const TestIcon = ({ state }) => {
            if (state === 'testing') {
              return h(
                'svg',
                { className: 'dbc-spin', width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', 'aria-hidden': 'true' },
                h('path', { d: 'M21 12a9 9 0 1 1-4.2-7.6' }),
              )
            }
            if (state === 'ok') return h('span', { 'aria-hidden': 'true' }, '✓')
            if (state === 'fail') return h('span', { 'aria-hidden': 'true' }, '✕')
            return h(
              'svg',
              { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', 'aria-hidden': 'true' },
              h('path', { d: 'M10 13a5 5 0 0 0 7.1 0l3-3a5 5 0 0 0-7.1-7.1L11 4' }),
              h('path', { d: 'M14 11a5 5 0 0 0-7.1 0l-3 3a5 5 0 0 0 7.1 7.1L13 20' }),
            )
          }

          /** 连接行：单击选中、右侧 测试/编辑脚本/删除。 */
          const connNode = (conn, depth, containerGroupId, nextId) => {
            const groupId = containerGroupId === 'conn' ? '' : (containerGroupId ?? '')
            // 权限以 connections 里的最新值为准：切换 ro/rw 后只刷新了那份 state
            const mode = connections.find((c) => c.id === conn.id)?.mode ?? conn.mode
            return h(
              'div',
              {
                key: conn.id,
                className: 'dbc-trow'
                  + (conn.id === attach ? ' active' : '')
                  + (drag?.kind === 'conn' && drag.id === conn.id ? ' dragging' : '')
                  + (dropAt?.rowRef === 'c:' + conn.id && dropAt.pos === 'before' ? ' drop-before' : '')
                  + (dropAt?.rowRef === 'c:' + conn.id && dropAt.pos === 'after' ? ' drop-after' : ''),
                style: { paddingLeft: 4 + depth * 14 + 'px' },
                draggable: true,
                onClick: (e) => {
                  e.stopPropagation()
                  setSelectedGroup('')
                  setConnId(conn.id)
                },
                onDragStart: (e) => {
                  e.stopPropagation()
                  const payload = { kind: 'conn', id: conn.id, name: conn.name }
                  dragRef.current = payload
                  setDrag(payload)
                  try {
                    e.dataTransfer.setData('text/plain', 'dbc-conn:' + conn.id)
                    e.dataTransfer.effectAllowed = 'move'
                  } catch {
                    // 忽略
                  }
                },
                onDragEnd: () => {
                  dragRef.current = null
                  setDrag(null)
                  setDropAt(null)
                },
                onDragOver: (e) =>
                  dragOverRow(
                    e,
                    // 上半：插到这条连接之前
                    { rowRef: 'c:' + conn.id, pos: 'before', groupId, beforeId: 'c:' + conn.id },
                    // 下半：插到它的下一条之前（没有下一条就是该分组末尾）
                    { rowRef: 'c:' + conn.id, pos: 'after', groupId, beforeId: nextId ? 'c:' + nextId : '' },
                  ),
                onDragLeave: () => setDropAt((prev) => (prev?.rowRef === 'c:' + conn.id ? null : prev)),
                onDrop: (e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  dropOn()
                },
              },
              h('span', { className: 'dbc-tarrow leaf' }, null),
              h(
                'span',
                {
                  className: 'dbc-ticon ' + (conn.broken ? 'broken' : conn.driver === 'http' ? 'http' : 'conn'),
                  title: kindLabel(conn.driver) + (conn.broken ? ' · 连接脚本损坏' : ''),
                },
                h(ConnIcon, { kind: conn.driver, broken: conn.broken }),
              ),
              h('span', { className: 'dbc-tlabel' }, conn.name),
              conn.broken
                ? h('span', { className: 'dbc-tbadge' }, '脚本无法解析')
                : h(
                    'span',
                    {
                      className: 'dbc-tmode ' + mode,
                      title: 'Agent 权限：' + (MODE_TEXT[mode] ?? mode) + '——要改请点右侧铅笔进编辑',
                    },
                    MODE_TEXT[mode] ?? mode,
                  ),
              h('span', { className: 'dbc-tspacer' }),
              h(
                'div',
                { className: 'dbc-tacts' },
                conn.broken
                  ? null
                  : h(
                      'button',
                      {
                        className: 'dbc-iconbtn' + (checks[conn.id]?.state === 'ok' ? ' ok' : checks[conn.id]?.state === 'fail' ? ' fail' : ''),
                        title: '测试连接（只验证能不能连上，不执行任何业务 SQL）',
                        'aria-label': '测试连接',
                        disabled: checks[conn.id]?.state === 'testing',
                        onClick: (e) => { e.stopPropagation(); test(conn.id) },
                      },
                      h(TestIcon, { state: checks[conn.id]?.state === 'testing' ? 'testing' : 'idle' }),
                    ),
                conn.broken
                  ? null
                  : h(
                      'button',
                      {
                        className: 'dbc-iconbtn',
                        title: '编辑连接（主机、账号、密码、Agent 权限）',
                        'aria-label': '编辑连接',
                        onClick: (e) => { e.stopPropagation(); setEditing({ conn: { ...conn, mode } }) },
                      },
                      h('span', { className: 'dbc-flip', 'aria-hidden': 'true' }, '✎'),
                    ),
                h(
                  'button',
                  {
                    className: 'dbc-iconbtn danger',
                    title: '删除连接（同时删脚本和密码）',
                    'aria-label': '删除连接',
                    onClick: (e) => { e.stopPropagation(); removeConnection(conn) },
                  },
                  h(
                    'svg',
                    { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
                    h('path', { d: 'M4 7h16' }),
                    h('path', { d: 'M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2' }),
                    h('path', { d: 'M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12' }),
                    h('path', { d: 'M10 11v6M14 11v6' }),
                  ),
                ),
              ),
            )
          }

          /** 危险操作确认条（替代 window.confirm）。 */
          const confirmBar = confirm
            ? h(
                'div',
                { className: 'dbc-confirmbar' },
                h('div', { className: 'dbc-confirmtext' },
                  h('strong', null, confirm.title),
                  confirm.desc ? h('span', null, confirm.desc) : null),
                h(
                  'div',
                  { className: 'dbc-confirmactions' },
                  h('button', { className: 'dbc-btn sm danger', disabled: confirm.busy, onClick: submitConfirm }, confirm.busy ? '…' : (confirm.confirmLabel ?? '确定')),
                  confirm.extraLabel
                    ? h('button', { className: 'dbc-btn sm danger', disabled: confirm.busy, onClick: submitConfirmExtra }, confirm.extraLabel)
                    : null,
                  h('button', { className: 'dbc-btn sm', onClick: cancelConfirm }, '取消'),
                ),
              )
            : null

          // 工具条/全局权限 与 连接树 拆成两张卡片：视觉上分开，树高了也不会把顶部挤乱
          return h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
            h(
            'div',
            {
              className: 'dbc-card',
              style: { gap: '6px' },
              onClick: () => {
                setConnId('')
                setSelectedGroup('')
              },
            },
            h(
              'div',
              {
                className: 'dbc-toolbar',
                // 只有点在按钮上才拦冒泡；工具栏右侧的空白要能冒到卡片去取消选中
                onClick: (e) => {
                  const el = e.target && e.target.closest ? e.target : null
                  if (el && el.closest('button')) e.stopPropagation()
                },
              },
              h(
                'button',
                {
                  className: 'dbc-iconbtn',
                  title: createTarget ? '新建连接（落在分组 ' + createTarget + ' 下）' : '新建连接（落在顶层）',
                  'aria-label': '新建连接',
                  onClick: () => setEditing({ conn: null, groupId: createTarget }),
                },
                '＋ 新建连接',
              ),
              h(
                'button',
                {
                  className: 'dbc-iconbtn',
                  title: createTarget ? '在分组 ' + createTarget + ' 下新建子分组' : '新建分组（落在顶层）',
                  'aria-label': '新建分组',
                  onClick: () => addGroup(createTarget),
                },
                '🗀 新建分组',
              ),
              h('button', { className: 'dbc-iconbtn', 'aria-label': '刷新连接目录', onClick: refresh }, '⟳ 刷新'),
            ),
            groupEditBar,
            confirmBar,
            ),
            // 第二张卡片：连接目录树（空白处点一下同样取消选中）
            h(
              'div',
              {
                className: 'dbc-card',
                style: { gap: '6px', flex: '1 1 auto', minHeight: 0 },
                onClick: () => {
                  setConnId('')
                  setSelectedGroup('')
                },
              },
            // 全局权限闸：从工具栏挪到树卡顶部，缩小一档，离连接列表更近
            h(
              'div',
              {
                className: 'dbc-globalgate' + (writePolicy === 'write' ? '' : ' on'),
                onClick: (e) => e.stopPropagation(),
              },
              h('span', { className: 'dbc-globalgate-label' }, '全局权限：'),
              h(
                'select',
                {
                  className: 'dbc-select',
                  style: { flex: '0 0 auto', minWidth: '96px' },
                  'aria-label': '全局权限',
                  value: writePolicy,
                  title: '只影响运行时：把这里调回「跟随连接」，各连接立即恢复自己的权限',
                  onChange: (e) => changeWritePolicy(e.target.value),
                },
                h('option', { value: 'write' }, '跟随连接（默认）'),
                h('option', { value: 'confirm' }, '全部需审批'),
                h('option', { value: 'read' }, '全部只读'),
              ),
              writePolicy === 'write' ? null : h('span', { className: 'dbc-badge fail' }, '生效中'),
            ),
            writePolicy !== 'write'
              ? h(
                  'div',
                  { className: 'dbc-notice ' + (writePolicy === 'read' ? 'error' : 'warn'), onClick: (e) => e.stopPropagation() },
                  h(
                    'span',
                    { className: 'dbc-notice-text' },
                    writePolicy === 'read'
                      ? '全局只读生效中：所有连接的写入都会被拒绝，连接自己设的「读写」暂时无效。'
                      : '全局审批生效中：所有写入都要在对话里确认，「读写」连接也一样。',
                  ),
                  h('button', { className: 'dbc-btn sm', onClick: () => changeWritePolicy('write') }, '恢复跟随连接'),
                )
              : null,
            tree !== null && total === 0 && groups.length === 0
              ? h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: '8px', alignItems: 'center', padding: '16px 0' } },
                  h('div', { className: 'dbc-muted' }, '这个工作区还没有连接——每个连接一条独立脚本'),
                  h(
                    'div',
                    { className: 'dbc-row' },
                    h('button', { className: 'dbc-btn primary', onClick: () => setEditing({ conn: null, groupId: '' }) }, '新建连接'),
                    h('button', { className: 'dbc-btn', onClick: () => addGroup('') }, '新建分组'),
                  ),
                )
              : h(
                  'div',
                  { className: 'dbc-tree' },
                  groups.map((group) => groupNode(group, 0)),
                  ungrouped.length > 0
                    ? h(
                        'div',
                        { className: 'dbc-tnode' },
                        h(
                          'div',
                          {
                            className: 'dbc-trow dbc-tgroup dbc-troot'
                              + (dropAt?.rowRef === 'conn' && dropAt.pos === 'before' ? ' drop-before' : '')
                              + (dropAt?.rowRef === 'conn' && dropAt.pos === 'after' ? ' drop-into' : ''),
                            onDragOver: (e) => dragOverRow(e, 'conn', 'group'),
                            onDragLeave: () => setDropAt((prev) => (prev?.rowRef === 'conn' ? null : prev)),
                            onDrop: (e) => {
                              e.preventDefault()
                              e.stopPropagation()
                              dropOn()
                            },
                          },
                          h('span', { className: 'dbc-tarrow leaf' }, null),
                          h('span', { className: 'dbc-ticon folder' }, h(FolderIcon, null)),
                          h('span', { className: 'dbc-tlabel' }, '未分组'),
                          h('span', { className: 'dbc-tcount' }, String(ungrouped.length)),
                        ),
                        h('div', { className: 'dbc-tkids' }, ungrouped.map((conn, i, list) => connNode(conn, 1, 'conn', list[i + 1]?.id ?? ''))),
                      )
                    : null,
                ),
            ),
          )
        }


        // ── SQL 控制台 ───────────────────────────────────────────
        const sqlPage = () => {
          // 多语句执行时按「结果 1 / 结果 2 …」分标签，每条结果各自分页
          const batchItem =
            batchResults.length > 0
              ? batchResults[Math.min(Math.max(0, activeBatch), batchResults.length - 1)]
              : null
          const visibleResult = batchItem ? batchItem.result : result
          const visibleRows = batchItem ? (batchItem.result?.rows ?? []) : rowCache.rows
          // 翻页在**已取回的缓存**里切，不查库；只有翻过缓存末尾才需要「加载更多」
          const pageCount = Math.max(1, Math.ceil(visibleRows.length / resultPageSize))
          const safePage = Math.min(Math.max(1, resultPage), pageCount)
          const pageRows = visibleRows.slice((safePage - 1) * resultPageSize, safePage * resultPageSize)
          const pageResult = visibleResult ? { ...visibleResult, rows: pageRows, rowCount: pageRows.length } : visibleResult
          // 和连接管理一致：主体内容（结果区）放到下方单独一张卡片
          return h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: '2px', flex: '1 1 auto', minHeight: 0 } },
            h(
            'div',
            { className: 'dbc-card dbc-card-fill', style: { flex: '0 0 auto' } },
            h(
              'div',
              // 间距归零：左右之间只留那根 8px 分隔条（原来 8+8+8=24px，比数据浏览宽太多）
              { className: 'dbc-row', style: { alignItems: 'stretch', gap: 0, flexWrap: 'nowrap' } },
              h(
                'div',
                // 高度由 align-items:stretch 撑满整行；右列高度 = 数据源行 + 操作行 + 固定 220px 的编辑器，
                // 所以窗口列表自然和编辑器区域同高，剩下的高度留给下面的常驻结果区。
                {
                  className: 'dbc-sqldocs',
                  ref: docsBoxRef,
                  // 最小 120；右侧编辑器至少留 220（228 = 220 + 8px 分隔条），窄面板下不把它挤没
                  style: { flex: '0 0 auto', width: docsWidth + 'px', minWidth: '120px', maxWidth: 'calc(100% - 228px)' },
                },
                // 「+ 新建」放在左上角，固定住不跟着列表滚
                h('button', { className: 'dbc-btn sm dbc-sqldocs-add', onClick: addDoc }, '+ 新建'),
                // 只有窗口列表滚动
                h(
                  ScrollBox,
                  { className: 'dbc-sqldocs-list' },
                  sqlDocs.map((doc, i) =>
                    h(
                      'div',
                      {
                        key: doc.id,
                        className: 'dbc-sqldoc' + (i === activeDoc ? ' active' : ''),
                        onClick: () => switchDoc(i),
                      },
                      h(
                        'div',
                        { className: 'dbc-sqldoc-top' },
                        h('span', { className: 'dbc-sqldoc-name' }, '窗口 ' + (i + 1)),
                        sqlDocs.length > 1
                          ? h(
                              'button',
                              {
                                className: 'dbc-sqldoc-x',
                                onClick: (e) => {
                                  e.stopPropagation()
                                  closeDoc(i)
                                },
                              },
                              '×',
                            )
                          : null,
                      ),
                      // 每个窗口自己选的数据源，名字写在下面 —— 一眼能看出哪个窗口连的是哪个库
                      h(
                        'span',
                        { className: 'dbc-sqldoc-conn' },
                        connections.find((c) => c.id === doc.connId)?.name ?? '未选连接',
                      ),
                    ),
                  ),
                ),
              ),
              // 左右之间的竖分隔条：拖它改窗口列表宽度，双击复位
              h('div', {
                className: 'dbc-vbar',
                title: '拖动调整窗口列表宽度，双击恢复默认',
                onMouseDown: startDocsResize,
                onDoubleClick: () => setDocsWidth(168),
              }),
              h(
                'div',
                // dbc-sqlcol：竖排 + 吃掉行内剩余高度，末位的结果表再吃掉它的剩余
                {
                  className: 'dbc-sqlcol',
                  style: { minWidth: '220px' },
                },
                // 当前窗口的数据源（放右边，跟编辑器走）+ 只读切换 + 地址
                connPicker(
                  current
                    ? h(
                        'span',
                        { className: 'dbc-row', style: { flex: 'none', gap: '6px', flexWrap: 'nowrap' } },
                        // SQL 控制台自己的权限（与连接管理那个无关）：点一下 ro ↔ rw 循环
                        h(
                          'button',
                          {
                            className: 'dbc-badge dbc-badge-btn' + (sqlMode === 'ro' ? '' : ' ' + sqlMode),
                            title:
                              sqlMode === 'ro'
                                ? '当前只读：写会被拒绝。点击切成可写'
                                : '当前可写。点击切回只读',
                            onClick: toggleSqlMode,
                          },
                          sqlMode === 'ro' ? '只读' : '可写',
                        ),
                        writePolicy !== 'write'
                          ? h(
                              'span',
                              { className: 'dbc-badge fail', title: '全局写入限制生效中（在「连接管理」页顶部可关闭）' },
                              writePolicy === 'read' ? '全局只读' : '全局审批',
                            )
                          : null,
                        h(
                          'span',
                          {
                            // 读表清单的状态直接用颜色表现在地址上（不再单独一行文字）：
                            // 读取中=琥珀、读取完成=绿、失败=红；失败的完整原因在悬浮提示里
                            className:
                              'dbc-mono dbc-conn-addr' +
                              (sqlReadState === 'loading' ? ' is-loading' : '') +
                              (sqlReadState === 'ok' ? ' is-ok' : '') +
                              (sqlReadState === 'error' ? ' is-error' : ''),
                            title:
                              sqlReadState === 'error'
                                ? '读取表清单失败：' + (sqlReadErrorConns[attach] ?? '')
                                : sqlReadState === 'loading'
                                  ? '正在读取表清单…'
                                  : sqlReadState === 'ok'
                                    ? '表清单已就绪'
                                    : '',
                            style: { fontSize: '11px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                          },
                          (current.user ?? '') + '@' + (current.host ?? '') + ':' + (current.port ?? '') + '/' + (current.service ?? ''),
                        ),
                      )
                    : null,
                  // 不显示连接的模式标签 —— 那个是给 AI 的权限，在这个页会混淆
                  { showConnMode: false },
                ),
                // 错误框：宽度随内容（紧凑贴在左边），「完整报错」放在同一行右侧；
                // 展开的原文另起一行、限高滚动。
                error
                  ? h(
                      'div',
                      { className: 'dbc-errbox' },
                      errorRaw && errorRaw !== error
                        ? h(
                            'details',
                            null,
                            h(
                              'summary',
                              { className: 'dbc-errsummary' },
                              h('span', { className: 'dbc-errtext' }, error),
                              h('span', { className: 'dbc-errtoggle' }, '完整报错'),
                            ),
                            h('pre', { className: 'dbc-mono dbc-errfull' }, errorRaw),
                          )
                        : h('div', { className: 'dbc-errtext' }, error),
                    )
                  : null,
                !error && notice
                  ? h(
                      'div',
                      // 占满宽度 + 左对齐，位置固定不漂移
                      { className: 'dbc-notice ' + (notice && typeof notice === 'object' ? notice.kind ?? 'info' : 'info') },
                      notice && typeof notice === 'object' ? notice.text : notice,
                    )
                  : null,
                // 编辑器上方的操作行：右对齐 —— 执行就在输入区右上角
                h(
                  'div',
                  // 窄宽度下**换行**而不是互相压住：容器允许 wrap，按钮 flex:none 保持原尺寸
                  { className: 'dbc-row', style: { flexWrap: 'wrap', justifyContent: 'flex-end', rowGap: '6px' } },
                  h('span', { style: { flex: '1 1 100%', height: 0 } }),
                  // 设置：小齿轮放最左，内容走浮层，不占主界面
                  h(
                    'button',
                    {
                      className: 'dbc-iconbtn dbc-gear' + (showSettings ? ' active' : ''),
                      style: { flex: 'none' },
                      title: '设置（缩写替换 / 语法高亮）',
                      'aria-label': '设置',
                      onClick: (e) => {
                        const rect = e.currentTarget.getBoundingClientRect()
                        setSettingsPos({
                          top: rect.bottom + 6,
                          left: Math.max(8, Math.min(rect.left, window.innerWidth - 400)),
                        })
                        setShowSettings(!showSettings)
                      },
                    },
                    h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
                      h('circle', { cx: 12, cy: 12, r: 3 }),
                      h('path', { d: 'M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z' }),
                    ),
                  ),
                  h('span', { style: { flex: '1 1 auto' } }),
                  hasSelection
                    ? h('span', { className: 'dbc-mono dbc-muted', style: { fontSize: '11px', flex: 'none' } }, '只跑选中的那段')
                    : null,
                  h(
                    'button',
                    {
                      className: 'dbc-btn sm',
                      style: { flex: 'none' },
                      disabled: busy || sql.trim() === '',
                      onClick: () => setSql(formatSql(sql, formatRules)),
                    },
                    '美化',
                  ),

                  h(
                    'button',
                    {
                      className: 'dbc-btn sm',
                      style: { flex: 'none' },
                      disabled: busy,
                      title: '把当前编辑器（或选中）拆成多条语句，在同一个连接里作为一个事务执行：全部成功才提交，任何一条失败整体回滚',
                      onClick: runScript,
                    },
                    '事务执行',
                  ),
                  h(
                    'button',
                    {
                      className: 'dbc-btn sm primary',
                      style: { flex: 'none' },
                      disabled: busy,
                      onClick: () => run(undefined),
                    },
                    busy ? '执行中…' : hasSelection ? '执行选中' : '执行',
                  ),
                ),
                h(
                  'div',
                  // 高度由 CSS 的 flex:1 决定（吃右列剩余），不再写死——底部靠结果表贴底
                  { className: 'dbc-sqlwrap', ref: editorBoxRef, style: { height: editorHeight + 'px' } },
                  h(
                    'div',
                    { className: 'dbc-edwrap' },
                    h('pre', {
                      className: 'dbc-hl',
                      ref: hlRef,
                  'aria-hidden': true,
                  dangerouslySetInnerHTML: { __html: highlightSql(sql, hlStyle, sqlError ? sqlError.range : null) },
                }),
                h('textarea', {
                  ref: boxRef,
                  className: 'dbc-sqlarea',
                  value: sql,
                  spellCheck: false,
                  onChange: onSqlChange,
                  onKeyDown,
                  onScroll: syncScroll,
                  onSelect: (e) => setHasSelection(e.target.selectionStart !== e.target.selectionEnd),
                  onBlur: () => setTimeout(closeSuggest, 120),
                }),
              ),
              sqlSuggest
                ? h(
                    'div',
                    { className: 'dbc-suggest', style: { left: sqlSuggest.x + 'px', top: sqlSuggest.y + 'px' } },
                    sqlSuggest.list.map((item, i) => {
                      // 候选项可以是字符串，也可以是 { name, label, insert }（如「(所有列)」）
                      const label = typeof item === 'string' ? item : String(item?.label ?? item?.name ?? '')
                      const key = typeof item === 'string' ? item : String(item?.name ?? i)
                      return h(
                        'div',
                        {
                          key: i + '-' + key,
                          className: 'dbc-suggest-item' + (i === sqlSuggest.index ? ' active' : ''),
                          onMouseDown: (e) => {
                            e.preventDefault()
                            insertSuggestion(item)
                          },
                        },
                        label,
                      )
                    }),
                  )
                : null,
                ),
            // 缩写替换表配置（存 localStorage）
            showSettings
              ? [
                  h('div', { key: 'smask', className: 'dbc-settings-mask', onClick: () => setShowSettings(false) }),
                  h(
                  'div',
                  {
                    key: 'spop',
                    className: 'dbc-settings-pop',
                    ref: settingsRef,
                    onScroll: syncPopBar,
                    style: settingsPos,
                  },
                  // 浮动滚动条（不占布局宽度，可按住拖动）
                  popBar
                    ? h('div', {
                        key: 'sbar',
                        className: 'dbc-floatbar',
                        title: '按住拖动可滚动',
                        onMouseDown: startPopDrag,
                        onWheel: (e) => {
                          const el = settingsRef.current
                          if (!el) return
                          el.scrollTop += e.deltaY
                          syncPopBar()
                        },
                        style: { top: popBar.top + 'px', height: popBar.height + 'px' },
                      })
                    : null,
                  h(
                    'div',
                    { className: 'dbc-settings-head' },
                    h('span', null, '设置'),
                    h('button', { className: 'dbc-settings-x', title: '关闭', 'aria-label': '关闭设置', onClick: () => setShowSettings(false) }, '✕'),
                  ),
                  h(
                  'div',
                  { className: 'dbc-builder' },
                  h(
                    'div',
                    { className: 'dbc-row', style: { flexWrap: 'nowrap' } },
                    h('span', { className: 'dbc-builder-label', style: { flex: 'none' } }, '锁等待超时'),
                    h('input', {
                      className: 'dbc-input sm',
                      type: 'number',
                      min: 0,
                      max: 600,
                      step: 1,
                      style: { width: '72px', flex: 'none' },
                      value: String(lockTimeout),
                      onChange: (e) => setLockTimeout(Math.min(600, Math.max(0, Number(e.target.value) || 0))),
                      onBlur: (e) => saveLockTimeout(Number(e.target.value)),
                    }),
                    h(
                      'span',
                      { className: 'dbc-muted', style: { fontSize: '11px' } },
                      '秒（0 = 不设）',
                    ),
                  ),
                  h(
                    'div',
                    { className: 'dbc-row', style: { flexWrap: 'wrap' } },
                    h('span', { className: 'dbc-builder-label', style: { flex: 'none' } }, 'Oracle Client'),
                    h('input', {
                      className: 'dbc-input sm',
                      type: 'text',
                      value: oracleClient,
                      placeholder: '留空 = 自动检测/复用',
                      'aria-label': 'Oracle Instant Client 默认路径',
                      style: { flex: '1', minWidth: '180px' },
                      onChange: (e) => setOracleClient(e.target.value),
                      onBlur: (e) => saveOracleClient(e.target.value),
                    }),
                    h(
                      'span',
                      { className: 'dbc-muted', style: { width: '100%', fontSize: '11px' } },
                      '所有 Oracle 连接共用；连接自己的 Instant Client 路径优先',
                    ),
                  ),
                  h(
                    'div',
                    { className: 'dbc-row', style: { flexWrap: 'wrap' }, 'data-dbc': 'python-row' },
                    h('span', { className: 'dbc-builder-label', style: { flex: 'none' } }, 'Python'),
                    h(
                      'span',
                      {
                        className: 'dbc-muted',
                        style: { flex: '1 1 auto', minWidth: '0', fontSize: '11px', wordBreak: 'break-all' },
                        'data-dbc': 'python-info',
                      },
                      status && status.pythonReady === false
                        ? '未找到（将尝试 DSH 自带）'
                        : status
                          ? String(status.pythonPath ?? '') +
                            '（' +
                            String(status.pythonVersion ?? '未知版本') +
                            '，' +
                            ({ configured: '设置指定', env: '环境变量', path: '系统 PATH', bundled: 'DSH 自带' }[status.pythonSource] ?? '未知来源') +
                            '）'
                          : '检测中…',
                    ),
                    h(
                      'button',
                      {
                        className: 'dbc-btn sm',
                        style: { flex: 'none' },
                        disabled: installing,
                        'data-dbc': 'settings-install-drivers',
                        onClick: installDrivers,
                      },
                      installing ? '安装中…' : '安装驱动',
                    ),
                  ),
                  h(
                    'div',
                    { className: 'dbc-row', style: { flexWrap: 'wrap' }, 'data-dbc': 'dm-client' },
                    h('span', { className: 'dbc-builder-label', style: { flex: 'none' } }, '达梦客户端'),
                    h(
                      'button',
                      {
                        className: 'dbc-btn sm',
                        style: { flex: 'none' },
                        disabled: dmClientsBusy,
                        'data-dbc': 'dm-client-refresh',
                        onClick: () => scanDmClients(),
                      },
                      dmClientsBusy ? '扫描中…' : '刷新',
                    ),
                    h(
                      'div',
                      { style: { flex: '1 1 100%', minWidth: '0', display: 'flex', flexDirection: 'column', gap: '4px' } },
                      dmClientsBusy || (dmClients === null && dmClientsError === '')
                        ? h('span', { className: 'dbc-muted', style: { fontSize: '11px' } }, '扫描中…')
                        : dmClientsError !== ''
                          ? h(
                              'span',
                              { className: 'dbc-muted', style: { fontSize: '11px', color: 'var(--dbc-danger)' }, 'data-dbc': 'dm-client-error' },
                              '扫描失败：' + dmClientsError,
                            )
                          : dmClients.length === 0
                            ? [
                                h('span', { key: 'empty', className: 'dbc-muted', style: { fontSize: '11px' } }, '没有找到达梦客户端目录。'),
                                h(
                                  'details',
                                  { key: 'hint' },
                                  h('summary', { className: 'dbc-muted', style: { fontSize: '11px', cursor: 'pointer' } }, '怎么找到达梦客户端？'),
                                  h(
                                    'div',
                                    { className: 'dbc-muted', style: { fontSize: '11px', marginTop: '4px', lineHeight: '1.5' } },
                                    '如果这台机器装了达梦客户端（DM8 安装包里的 Client 组件），把它的 bin 目录加进环境变量 DSH_DB_CONSOLE_DM_CLIENT，或装好后点刷新重扫。' +
                                      (dmClientsBits === null ? '' : '（当前 Python 为 ' + dmClientsBits + ' 位）'),
                                  ),
                                ),
                              ]
                            : [
                                ...dmClients.slice(0, 5).map((client, i) =>
                                  h(
                                    'div',
                                    {
                                      key: 'dm-' + i,
                                      className: 'dbc-row',
                                      style: { flexWrap: 'nowrap', gap: '6px' },
                                      'data-dbc': 'dm-client-item',
                                    },
                                    h(
                                      'span',
                                      {
                                        className: 'dbc-muted',
                                        style: { flex: '1 1 auto', minWidth: '0', fontSize: '11px', wordBreak: 'break-all' },
                                      },
                                      String(client.path ?? '') +
                                        ' · ' +
                                        String(client.bits ?? '?') +
                                        ' 位 · ' +
                                        (client.hasSsl === true ? '有' : '无') +
                                        ' SSL 库',
                                    ),
                                    client.usable === true
                                      ? h(
                                          'button',
                                          {
                                            className: 'dbc-btn sm',
                                            style: { flex: 'none' },
                                            disabled: dmImporting !== '',
                                            'data-dbc': 'dm-client-import-btn',
                                            onClick: () => importDmClient(client),
                                          },
                                          dmImporting === client.path ? '导入中…' : '导入',
                                        )
                                      : h(
                                          'span',
                                          { className: 'dbc-muted', style: { flex: 'none', fontSize: '11px' } },
                                          '位数不匹配',
                                        ),
                                  ),
                                ),
                                dmClients.length > 5
                                  ? h(
                                      'span',
                                      { key: 'more', className: 'dbc-muted', style: { fontSize: '11px' } },
                                      '还有 ' + (dmClients.length - 5) + ' 个…',
                                    )
                                  : null,
                              ],
                      dmImportMsg
                        ? h(
                            'div',
                            {
                              className: 'dbc-notice ' + (dmImportMsg.kind === 'ok' ? 'ok' : 'error'),
                              'data-dbc': 'dm-client-import-msg',
                            },
                            h('span', { className: 'dbc-notice-text' }, dmImportMsg.text),
                          )
                        : null,
                    ),
                  ),
                  h(
                    'div',
                    { className: 'dbc-row', style: { flexWrap: 'nowrap' }, 'data-dbc': 'auto-install' },
                    h('span', { className: 'dbc-builder-label', style: { flex: 'none' } }, '自动安装'),
                    h('input', {
                      type: 'checkbox',
                      checked: !status || status.autoInstallDrivers !== false,
                      onChange: (e) => saveAutoInstallDrivers(e.target.checked),
                    }),
                    h(
                      'span',
                      { className: 'dbc-muted', style: { fontSize: '11px' } },
                      '缺驱动时自动安装（首次使用需联网）',
                    ),
                  ),
                  h(
                    'div',
                    { className: 'dbc-row', style: { flexWrap: 'nowrap' } },
                    h('span', { className: 'dbc-builder-label', style: { flex: 'none' } }, '常驻连接'),
                    h('input', {
                      type: 'checkbox',
                      checked: keepAlive,
                      onChange: (e) => saveKeepAlive(e.target.checked),
                    }),
                    h(
                      'span',
                      { className: 'dbc-muted', style: { fontSize: '11px' } },
                      '只读查询复用连接',
                    ),
                  ),
                  h(
                    'div',
                    { className: 'dbc-row' },
                    h('span', { className: 'dbc-builder-label' }, '缩写替换'),
                    h(
                      'span',
                      { className: 'dbc-muted', style: { fontSize: '11px' } },
                      '打缩写再按空格生效 · 存插件自己的 shortcuts.txt',
                    ),
                  ),
                  h('textarea', {
                    className: 'dbc-textarea dbc-replacebox',
                    value: replaceDraft,
                    spellCheck: false,
                    placeholder: 'sf = SELECT * FROM',
                    onChange: (e) => setReplaceDraft(e.target.value),
                  }),
                  h(
                    'div',
                    { className: 'dbc-row' },
                    h(
                      'button',
                      { className: 'dbc-btn sm', disabled: shortcutBusy, onClick: saveShortcuts },
                      shortcutBusy ? '保存中…' : '保存',
                    ),
                    h(
                      'button',
                      { className: 'dbc-btn sm', onClick: () => setReplaceDraft(stringifyShortcuts(DEFAULT_AUTO_REPLACES)) },
                      '恢复默认',
                    ),
                  ),
                  ),
                  // 语法高亮配置（对照 PL/SQL Developer 的「语法高亮」面板）
                  h(
                  'div',
                  { className: 'dbc-builder' },
                  h(
                    'div',
                    { className: 'dbc-row' },
                    h(
                      'label',
                      { className: 'dbc-row', style: { gap: '4px', fontSize: '11px', flex: 'none' } },
                      h('input', {
                        type: 'checkbox',
                        checked: hlStyle.enabled,
                        onChange: (e) => setHlEnabled(e.target.checked),
                      }),
                      '启用',
                    ),
                    h('button', { className: 'dbc-btn sm', onClick: () => saveHlStyle(defaultHlStyle(theme)) }, '恢复默认'),
                  ),
                  h(
                    'div',
                    { className: 'dbc-hlgrid' },
                    h('span', { key: 'h0' }),
                    h('span', { key: 'h1', className: 'dbc-muted' }, '加粗'),
                    h('span', { key: 'h2', className: 'dbc-muted' }, '斜体'),
                    h('span', { key: 'h3', className: 'dbc-muted' }, '文本'),
                    h('span', { key: 'h4', className: 'dbc-muted' }, '背景'),
                    h('span', { key: 'h5' }),
                    HL_KINDS.map(([kind, label]) => [
                      h('span', { key: kind + 'n', className: 'dbc-builder-label' }, label),
                      h('input', {
                        key: kind + 'b',
                        type: 'checkbox',
                        checked: !!hlStyle[kind].bold,
                        onChange: (e) => patchHlStyle(kind, { bold: e.target.checked }),
                      }),
                      h('input', {
                        key: kind + 'i',
                        type: 'checkbox',
                        checked: !!hlStyle[kind].italic,
                        onChange: (e) => patchHlStyle(kind, { italic: e.target.checked }),
                      }),
                      h('input', {
                        key: kind + 'c',
                        type: 'color',
                        value: hlStyle[kind].color || '#000000',
                        onChange: (e) => patchHlStyle(kind, { color: e.target.value }),
                      }),
                      h('input', {
                        key: kind + 'g',
                        type: 'color',
                        value: hlStyle[kind].bg || '#ffffff',
                        onChange: (e) => patchHlStyle(kind, { bg: e.target.value === '#ffffff' ? '' : e.target.value }),
                      }),
                      h('span', { key: kind + 'x' }),
                    ]).flat(),
                  ),
                  h(
                    'div',
                    { className: 'dbc-row', style: { flexWrap: 'nowrap' } },
                    h('span', { className: 'dbc-builder-label', style: { flex: 'none' } }, '自定义关键字'),
                    h('input', {
                      className: 'dbc-input sm',
                      style: { flex: '1 1 auto', minWidth: 0 },
                      placeholder: '空格分隔，例如 SYSDATE ROWNUM DUAL',
                      value: (hlStyle.customWords ?? []).join(' '),
                      onChange: (e) => setCustomWords(e.target.value),
                    }),
                  ),
                  ),
                  ),
                ]
              : null,
            pending
              ? h(
                  'div',
                  { className: 'dbc-notice error' },
                  h('div', null, '危险操作确认：' + (pending.kind ?? '')),
                  h('div', { className: 'dbc-mono' }, pending.statement),
                  h('div', null, pending.reason ?? ''),
                  h(
                    'div',
                    { className: 'dbc-row', style: { marginTop: '8px' } },
                    h('button', { className: 'dbc-btn danger', onClick: () => run(pending.challengeId), disabled: busy }, '确认执行'),
                    h('button', { className: 'dbc-btn', onClick: () => setPending(null) }, '取消'),
                  ),
                )
              : null,
            ),
            ),
            ),   // 编辑区卡片
            // 上下拖动条：放在两张卡片的**中间**（拖它改编辑器高度，结果区自动让位）
            h('div', {
              className: 'dbc-dragbar',
              title: '拖动调整编辑器与结果区的高度，双击恢复默认',
              onMouseDown: startEditorResize,
              onDoubleClick: () => setEditorHeight(220),
            }),
            // 结果区单独一张卡片：常驻显示，吃满剩余高度
            h(
              'div',
              {
                className: 'dbc-card' + (visibleResult && visibleResult.columns ? '' : ' is-disabled'),
                style: { flex: '1 1 auto', minHeight: '160px', display: 'flex', flexDirection: 'column', gap: 0 },
              },
            h(
              'div',
              { className: 'dbc-sqlresults', style: { flex: '1 1 auto' } },
              visibleResult && visibleResult.columns
                ? null
                : h('div', { className: 'dbc-sqlresults-empty' }, '执行后在下面显示结果'),
            // 多语句结果标签：一条语句一个标签，点着切换（单语句执行时不显示）
            batchResults.length > 1
              ? h(
                  'div',
                  { className: 'dbc-restabs' },
                  batchResults.map((item, index) =>
                    h(
                      'button',
                      {
                        key: index,
                        className: 'dbc-restab' + (index === activeBatch ? ' active' : ''),
                        title: item.sql ?? '',
                        onClick: () => {
                          setActiveBatch(index)
                          setResultPage(1)
                        },
                      },
                      '结果 ' +
                        (index + 1) +
                        '（' +
                        (item.result.columns
                          ? (item.result.rows ?? []).length + ' 行'
                          : '影响 ' + (item.result.affectedRows ?? 0) + ' 行') +
                        '）',
                    ),
                  ),
                )
              : null,
            // 选中的那条是写语句（没有结果列）：只报影响行数，不出表
            batchItem && !batchItem.result.columns
              ? h(
                  'div',
                  { className: 'dbc-row' },
                  h(
                    'span',
                    { className: 'dbc-mono dbc-muted', style: { fontSize: '11px' } },
                    '第 ' +
                      (activeBatch + 1) +
                      ' 条：' +
                      (batchItem.result.message ?? '执行完成') +
                      (batchItem.result.affectedRows === undefined
                        ? ''
                        : '（影响 ' + batchItem.result.affectedRows + ' 行）'),
                  ),
                )
              : null,
            // 结果分页条：翻页只在**已取回的缓存**里切（不查库）；缓存用尽才「加载更多」
            visibleResult && visibleResult.columns
              ? h(
                  'div',
                  { className: 'dbc-row', style: { flexWrap: 'nowrap' } },
                  h(
                    'span',
                    { className: 'dbc-mono dbc-muted', style: { fontSize: '11px', flex: 'none' } },
                    '第 ' +
                      safePage +
                      ' / ' +
                      pageCount +
                      ' 页 · 已取 ' +
                      visibleRows.length +
                      ' 行' +
                      (!batchItem && !rowCache.done ? '＋' : ''),
                  ),
                  h(
                    'button',
                    {
                      className: 'dbc-btn sm',
                      style: { flex: 'none' },
                      disabled: busy || safePage <= 1,
                      onClick: () => setResultPage(safePage - 1),
                    },
                    '‹ 上一页',
                  ),
                  h(
                    'button',
                    {
                      className: 'dbc-btn sm',
                      style: { flex: 'none' },
                      disabled: busy || safePage >= pageCount,
                      onClick: () => setResultPage(safePage + 1),
                    },
                    '下一页 ›',
                  ),
                  // 只有这里会真的去查库：把下一段追加进缓存（多语句结果没有「加载更多」）
                  batchItem || rowCache.done
                    ? null
                    : h(
                        'button',
                        {
                          className: 'dbc-btn sm',
                          style: { flex: 'none' },
                          disabled: busy,
                          onClick: () => run(undefined, { append: true }),
                        },
                        busy ? '加载中…' : '加载更多',
                      ),
                  h('span', { style: { flex: '1 1 auto' } }),
                  h(
                    'button',
                    {
                      className: 'dbc-btn sm',
                      style: { flex: 'none' },
                      title: '导出已取回的全部行（CSV，Excel 可直接打开）',
                      onClick: () =>
                        downloadText(
                          'query-' + exportStamp() + '.csv',
                          '\uFEFF' + rowsToCsv(visibleResult.columns, visibleRows),
                          'text/csv',
                        ),
                    },
                    '导出 CSV',
                  ),
                  h(
                    'button',
                    {
                      className: 'dbc-btn sm',
                      style: { flex: 'none' },
                      title: '导出已取回的全部行（JSON）',
                      onClick: () =>
                        downloadText(
                          'query-' + exportStamp() + '.json',
                          JSON.stringify(
                            visibleRows.map((row) =>
                              Object.fromEntries(visibleResult.columns.map((c, i) => [c, row[i] ?? null])),
                            ),
                            null,
                            2,
                          ),
                          'application/json',
                        ),
                    },
                    '导出 JSON',
                  ),
                  h(
                    'select',
                    {
                      className: 'dbc-select sm',
                      style: { flex: 'none' },
                      'aria-label': '每页行数',
                      value: String(resultPageSize),
                      onChange: (e) => {
                        setResultPageSize(Number(e.target.value))
                        setResultPage(1)
                      },
                    },
                    ROW_LIMITS.map((n) => h('option', { key: n, value: String(n) }, n + ' 行/页')),
                  ),
                )
              : null,
            visibleResult && visibleResult.columns
              ? h(DataTable, {
                  result: pageResult,
                  tall: true,
                  // 结果区是常驻弹性区域：交给 CSS 吃满剩余高度，不再写死像素
                })
              : null,
            ),   // 结果区
            ),   // 结果卡片
          )
        }

        const bodyOf = {
          connections: connectionsPage,
          browse: () =>
            // 不再把整页塞进一张卡：连接行一张卡，下面（表清单 / 数据预览）各自成卡、纵向撑满
            h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: '10px', flex: '1 1 auto', minHeight: 0 } },
              browseInner(),
            ),
          sql: sqlPage,
        }
        /** 数据浏览页在连接选择行之下再放内容：工具栏 / 结构区 / 数据区 纵向排列。 */
        function browseInner() {
          // flex 撑满：让下面那张「数据预览」卡能吃到剩余高度
          return h(
            'div',
            {
              className: 'dbc-col',
              style: { gap: '10px', flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' },
            },
            browsePageBody(),
          )
        }
        function browsePageBody() {
          // 模糊过滤：表名 + 表描述都参与，空格分隔多个关键词时要求**全部命中**（AND）。
          // 中文描述无大小写概念，toUpperCase 对它是空操作；表名有大小写，统一转大写再比。
          // 例：`hcb 客户` → 表名或描述里同时含 "HCB" 和 "客户"；`%`、`*` 当普通字符（不做通配符）。
          const terms = filter
            .toUpperCase()
            .split(/\s+/)
            .filter((w) => w !== '')
          const shown =
            terms.length === 0
              ? tables
              : tables.filter((t) => {
                  const hay = t.name.toUpperCase() + ' ' + String(t.comment ?? '').toUpperCase()
                  return terms.every((w) => hay.includes(w))
                })
          // 表清单可能有几千条：只渲染前 400 条。
          // 全量渲染时，拖动分隔条会触发成百上千行的重排，主线程被占满 —— 拖动就卡住/像"失效"。
          const LIST_RENDER_LIMIT = 400
          const shownRows = shown.slice(0, LIST_RENDER_LIMIT)
          const qualified = activeTable === '' ? '' : qualifiedName(owner, activeTable)
          // 工具栏：横跨整宽，先读清单再挑 schema 再筛表名
          const toolbar = h(
            'div',
            { className: 'dbc-row', key: 'bar', style: { flexWrap: 'nowrap' } },
            // 连接选择 + schema + 筛选：同一张卡、同一行（display:contents 让 pick 的字段直接排进这行）
            h('div', { key: 'conn', style: { display: 'contents' } }, connPicker()),
            // 未知库种（没有数据字典实现）时给一句可见说明 —— 否则只能对着一个灰按钮猜原因
            !attach || dialect
              ? null
              : h(
                  'span',
                  { className: 'dbc-muted', style: { fontSize: '11px', flex: '1 1 auto' } },
                  '当前库种（' + String(current?.driver ?? '?') + '）还没实现数据字典，只能去 SQL 控制台执行 SQL',
                ),
            // schema 下拉常驻：没有连接/没读到 schema 时显示占位，而不是留一个空槽位
            h(
              'select',
              {
                className: 'dbc-select sm',
                style: { flex: 'none', maxWidth: '170px' },
                'aria-label': 'schema',
                disabled: schemas.length === 0,
                value: owner,
                onChange: (e) => pickOwner(e.target.value),
              },
              schemas.length > 0
                ? schemas.map((s) => h('option', { key: s, value: s }, s))
                : h(
                    'option',
                    { value: '' },
                    attach === '' ? '（未选择连接）' : browseBusy ? '（读取中…）' : '（无 schema）',
                  ),
            ),
            h('input', {
              className: 'dbc-input sm',
              style: { flex: '1 1 140px', minWidth: 0 },
              placeholder: '筛选表名/描述',
              value: filter,
              onChange: (e) => setFilter(e.target.value),
            }),
          )
          // 不再走"只留工具栏"的捷径：上下两块卡片常驻，没数据时显示占位，
          // 这样切换连接/读取中时布局不会突然塌成一条，也不会闪。
          // 外面再套一层 flex 列容器：让下方「数据预览」这张卡片吃掉剩余高度，
          // 否则它只按内容高度渲染，下面会留一大片空白。
          return h(
            'div',
            // gap 2 与 SQL 控制台一致：横条夹在两卡之间，不再是一大片空隙
            { key: 'browse-page', style: { display: 'flex', flexDirection: 'column', gap: '2px', flex: '1 1 auto', minHeight: 0 } },
            [
            // 上区：高度可拖（下方分隔条），内含工具栏 + 表列表 / 表结构
            h(
              'div',
              // 整块（筛选行 + 表清单/结构）放进同一张卡片：schema / 筛选属于这张卡
              { className: 'dbc-browse-top dbc-card', key: 'top', ref: topBoxRef, style: { height: topHeight + 'px' } },
              toolbar,
            // 上区：左表列表，右表结构（常驻展开，带字段描述）；中间竖条可拖宽度
            h(
              'div',
              // 没选连接时整块区域不可交互（鼠标显示禁用），避免半可用状态误导
              {
                className:
                  'dbc-split' +
                  (attach === '' || tables.length === 0 || browseBusy ? ' is-disabled' : ''),
                key: 'top',
                style: { gap: 0 },
              },
              h(
                'div',
                // maxWidth 兜底：面板变窄时右列（表结构）不会被左边的记忆宽度挤没
                // 宽度上限 = 容器宽 − 220px（给右侧表结构留位置）；比 55% 更适合窄面板
                { className: 'dbc-col tree', ref: treeBoxRef, style: { flex: '0 0 ' + leftWidth + 'px', minWidth: '120px' } },
                h(
                  ScrollBox,
                  { className: 'dbc-browsetree' },
                  shown.length === 0
                    ? h(
                        'div',
                        { className: 'dbc-browserow dbc-muted' },
                        browseBusy
                          ? '读取中…'
                          : tables.length === 0
                            ? '（未读取到表）'
                            : filter.trim() !== ''
                              ? '（没有匹配的表）'
                              : '（空）',
                      )
                    : [
                      ...shownRows.map((t) =>
                        h(
                          'div',
                          {
                            key: t.name,
                            className: 'dbc-browserow' + (t.name === activeTable ? ' active' : ''),
                            onClick: () => openTable(t.name),
                            onContextMenu: (e) => {
                              e.preventDefault()
                              setObjMenu({ x: e.clientX, y: e.clientY, table: t })
                            },
                            title: t.name + (t.comment ? ' · ' + t.comment : ''),
                          },
                          h('span', { className: 'dbc-objname' }, t.name),
                          t.kind === 'VIEW' ? h('span', { className: 'dbc-objkind' }, '视图') : null,
                          // 对象注释跟在名字后面（没注释就不占位）
                          t.comment ? h('span', { className: 'dbc-objdesc', title: t.comment }, t.comment) : null,
                        ),
                      ),
                      shown.length > LIST_RENDER_LIMIT
                        ? h(
                            'div',
                            { key: '__more', className: 'dbc-browserow dbc-muted' },
                            '仅显示前 ' + LIST_RENDER_LIMIT + ' 条（共 ' + shown.length + '），用筛选缩小范围',
                          )
                        : null,
                    ],
                ),
              ),
              // 竖分隔条：左右拖动改「表列表」宽度，双击回到默认
              h('div', {
                key: 'colbar',
                className: 'dbc-vbar',
                title: '拖动调整左右宽度，双击恢复默认',
                // 不让行上的点击/拖拽抢走 mousedown，避免偶发拖不动
                onMouseDown: (e) => {
                  e.stopPropagation()
                  startColResize(e)
                },
                onDoubleClick: () => setLeftWidth(BROWSE_LEFT_DEFAULT),
              }),
              h(
                'div',
                { className: 'dbc-col', style: { flex: '1 1 auto', minWidth: 0 } },
                activeTable
                  ? h(
                      'div',
                      { className: 'dbc-col', style: { gap: '4px' } },
                      h(
                        'div',
                        { className: 'dbc-row', style: { flexWrap: 'nowrap' } },
                        h(
                          'span',
                          {
                            style: { fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                            title: qualified,
                          },
                          qualified,
                        ),
                        h('span', { className: 'dbc-mono dbc-muted', style: { fontSize: '11px', flex: 'none' } }, columns.length + ' 列'),
                      ),
                      h(
                        ScrollBox,
                        // 高度交给 .dbc-browse-top .dbc-tablewrap 的 flex 控制，
                        // 不能写内联 maxHeight —— 内联优先级更高，会顶住分隔条拖动。
                        { className: 'dbc-tablewrap' },
                        h(
                          'table',
                          { className: 'dbc-table' },
                          h(
                            'thead',
                            null,
                            h('tr', null, h('th', null, '列'), h('th', null, '类型'), h('th', null, '可空'), h('th', null, '描述')),
                          ),
                          h(
                            'tbody',
                            null,
                            columns.length === 0
                              ? h(
                                  'tr',
                                  null,
                                  h(
                                    'td',
                                    { colSpan: 4, className: 'dbc-mono dbc-muted' },
                                    browseBusy ? '读取中…' : '（没有字段）',
                                  ),
                                )
                              : columns.map((row, i) =>
                              h(
                                'tr',
                                { key: i },
                                // 悬浮只给「列名 · 字段描述」，类型/可空不弹提示
                                h(
                                  'td',
                                  { title: cellText(row[0]) + (row[3] ? ' · ' + cellText(row[3]) : '') },
                                  cellText(row[0]),
                                ),
                                h('td', null, cellText(row[1])),
                                h('td', null, cellText(row[2])),
                                h('td', { className: row[3] ? null : 'dbc-cell-null' }, row[3] ? cellText(row[3]) : '—'),
                              ),
                            ),
                          ),
                        ),
                      ),
                      // 索引与主键不在这里常驻 —— 右键表清单里的对象名查看
                    )
                  : h('div', { className: 'dbc-browse-empty', style: { minHeight: '180px' } }, '左侧选一张表'),
              ),
            ),
            ),
            // 拖动改上区高度；双击回到默认。
            // 常驻显示（不再依赖是否选了表）——和 SQL 控制台保持一致，任何时候都能拖。
            h(
                  'div',
                  {
                    className: 'dbc-dragbar',
                    key: 'drag',
                    title: '拖动调整高度，双击恢复默认',
                    onMouseDown: startResize,
                    onDoubleClick: () => {
                      // 同 SQL 编辑器：先清掉拖动留下的 inline 高度，否则会盖住 state
                      const box = topBoxRef.current
                      if (box) box.style.height = ''
                      setTopHeight(BROWSE_TOP_DEFAULT)
                    },
                  },
                ),
            // 下区：数据预览整宽（没选表时也给占位，布局保持稳定）
            h(
              'div',
              // 独立卡片：和上面「表清单/表结构」那张卡分开（与连接管理一致）；flex 撑满剩余高度
              {
                className:
                  'dbc-browse-bottom dbc-card' + (activeTable === '' || browseBusy ? ' is-disabled' : ''),
                key: 'bottom',
                style: { gap: '6px', flex: '1 1 auto', minHeight: '160px' },
              },
              !activeTable
                ? h(
                    'div',
                    { key: 'preview-head', className: 'dbc-row', style: { flexWrap: 'nowrap', flex: 'none' } },
                    h('span', { style: { flex: 'none', fontWeight: 600, fontSize: '12px' } }, '数据预览'),
                  )
                : null,
              !activeTable
                ? h('div', { className: 'dbc-browse-empty', key: 'preview-ph' }, '选择一张表后，在这里预览数据')
                : null,
              activeTable
                ? h(
                    'div',
                    { className: 'dbc-row', style: { flexWrap: 'nowrap' } },
                    h('span', { style: { flex: 'none', fontWeight: 600, fontSize: '12px' } }, '数据预览'),
                    h(
                      'button',
                      {
                        className: 'dbc-btn sm',
                        style: { flex: 'none' },
                        'aria-expanded': showBuilder,
                        onClick: () => setShowBuilder(!showBuilder),
                      },
                      (showBuilder ? '▾ ' : '▸ ') + '筛选/排序' + (activeConditionCount > 0 ? '（' + activeConditionCount + '）' : ''),
                    ),
                    h('span', { className: 'dbc-muted', style: { fontSize: '11px', flex: 'none' } }, '行数'),
                    h(
                      'select',
                      {
                        className: 'dbc-select sm',
                        style: { width: '70px', flex: 'none' },
                        'aria-label': '预览行数',
                        value: rowLimit,
                        onChange: (e) => changeRowLimit(Number(e.target.value)),
                      },
                      ROW_LIMITS.map((n) => h('option', { key: n, value: n }, String(n))),
                    ),
                    h('span', { style: { flex: '1 1 auto' } }),
                    // 翻页：不满一页就说明到头了
                    h(
                      'div',
                      { className: 'dbc-row', style: { flex: 'none', flexWrap: 'nowrap', gap: '4px' } },
                      h(
                        'button',
                        {
                          className: 'dbc-btn sm',
                          disabled: browseBusy || page <= 1,
                          'aria-label': '上一页',
                          onClick: () => gotoPage(page - 1),
                        },
                        '‹',
                      ),
                      h('span', { className: 'dbc-mono dbc-muted', style: { fontSize: '11px' } }, '第 ' + page + ' 页'),
                      h(
                        'button',
                        {
                          className: 'dbc-btn sm',
                          disabled: browseBusy || !preview || (preview.rows ?? []).length < rowLimit,
                          'aria-label': '下一页',
                          onClick: () => gotoPage(page + 1),
                        },
                        '›',
                      ),
                    ),
                    h('button', { className: 'dbc-btn sm', style: { flex: 'none' }, onClick: () => openTable(activeTable) }, '刷新'),
                    h('button', { className: 'dbc-btn sm', style: { flex: 'none' }, onClick: openInSqlConsole }, 'SQL'),
                  )
                : null,
              // 筛选 / 排序构造器（Navicat 那种多条件面板），默认收起
              showBuilder && activeTable
                ? h(
                    'div',
                    { className: 'dbc-builder' },
                    // 筛选
                    h(
                      'div',
                      { className: 'dbc-row' },
                      h('span', { className: 'dbc-builder-label' }, '筛选'),
                      h('button', { className: 'dbc-btn sm', onClick: addFilter }, '+ 条件'),
                    ),
                    filters.map((f, i) =>
                          h(
                            'div',
                            { className: 'dbc-filterrow' + (f.on === false ? ' off' : ''), key: 'f' + i },
                            h('input', {
                              type: 'checkbox',
                              className: 'dbc-filter-on',
                              'aria-label': '启用这条条件',
                              checked: f.on !== false,
                              onChange: (e) => updateFilter(i, { on: e.target.checked }),
                            }),
                            h(
                              'select',
                              {
                                className: 'dbc-select sm',
                                style: { flex: '0 1 170px', minWidth: 0 },
                                'aria-label': '筛选字段',
                                value: f.col,
                                onChange: (e) => updateFilter(i, { col: e.target.value }),
                              },
                              h('option', { value: '' }, '（选字段）'),
                              columns.map((c) => h('option', { key: String(c[0]), value: String(c[0]) }, String(c[0]))),
                            ),
                            h(OperatorSelect, { value: f.op, onChange: (op) => updateFilter(i, { op }) }),
                            h('input', {
                              className: 'dbc-input sm',
                              style: { flex: '1 1 auto', minWidth: '70px' },
                              placeholder: '值',
                              value: f.value,
                              disabled: NO_VALUE_OPERATORS.includes(f.op),
                              onChange: (e) => updateFilter(i, { value: e.target.value }),
                              onKeyDown: (e) => {
                                if (e.key === 'Enter') applyFilters()
                              },
                            }),
                            // 连接词：点一下在 AND / OR 之间切（存在下一条上，表示它怎么接到前一条）
                            i < filters.length - 1
                              ? h(
                                  'button',
                                  {
                                    className:
                                      'dbc-conn dbc-conn-btn' +
                                      (String(filters[i + 1]?.join ?? 'and').toLowerCase() === 'or' ? ' or' : ''),
                                    title: '点击切换 AND / OR',
                                    onClick: () =>
                                      updateFilter(i + 1, {
                                        join: String(filters[i + 1]?.join ?? 'and').toLowerCase() === 'or' ? 'and' : 'or',
                                      }),
                                  },
                                  String(filters[i + 1]?.join ?? 'and').toUpperCase(),
                                )
                              : h('span', { className: 'dbc-conn' }, ''),
                            h('button', { className: 'dbc-tmode', 'aria-label': '删除条件', onClick: () => removeFilter(i) }, '×'),
                          ),
                        ),
                    // 排序
                    h(
                      'div',
                      { className: 'dbc-row', style: { marginTop: '8px' } },
                      h('span', { className: 'dbc-builder-label' }, '排序方式'),
                      h('button', { className: 'dbc-btn sm', onClick: addOrder }, '+ 排序'),
                    ),
                    orders.map((o, i) =>
                          h(
                            'div',
                            { className: 'dbc-filterrow', key: 'o' + i },
                            h(
                              'select',
                              {
                                className: 'dbc-select sm',
                                style: { flex: '0 1 170px', minWidth: 0 },
                                'aria-label': '排序字段',
                                value: o.col,
                                onChange: (e) => updateOrder(i, { col: e.target.value }),
                              },
                              h('option', { value: '' }, '（选字段）'),
                              columns.map((c) => h('option', { key: String(c[0]), value: String(c[0]) }, String(c[0]))),
                            ),
                            h(
                              'select',
                              {
                                className: 'dbc-select sm',
                                style: { flex: 'none', width: '76px' },
                                'aria-label': '排序方向',
                                value: o.dir,
                                onChange: (e) => updateOrder(i, { dir: e.target.value }),
                              },
                              h('option', { value: 'asc' }, '升序'),
                              h('option', { value: 'desc' }, '降序'),
                            ),
                            h('button', { className: 'dbc-tmode', 'aria-label': '删除排序', onClick: () => removeOrder(i) }, '×'),
                          ),
                        ),
                    h(
                      'div',
                      { className: 'dbc-row', style: { marginTop: '8px' } },
                      h('button', { className: 'dbc-btn sm', style: { fontWeight: 600 }, onClick: applyFilters }, '应用筛选 & 排序'),
                      h('button', { className: 'dbc-btn sm', onClick: clearFilters }, '清空'),
                    ),
                  )
                : null,
              preview
                ? h(DataTable, {
                    result: preview,
                    tall: true,
                    // 列描述按 COLUMN_ID 的顺序传进去，和数据列一一对应
                    columnComments: columns.map((row) => (row[3] == null ? '' : String(row[3]))),
                  })
                : activeTable
                  ? h(
                      'div',
                      { className: 'dbc-browse-empty', style: { minHeight: '120px' } },
                      browseBusy ? '读取中…' : '（没有数据）',
                    )
                  : null,
                ),
            // 表清单右键菜单
            objMenu
              ? [
                  h('div', { key: 'omask', className: 'dbc-colmenu-mask', onClick: () => setObjMenu(null) }),
                  h(
                    'div',
                    { key: 'omenu', className: 'dbc-colmenu', style: { left: objMenu.x + 'px', top: objMenu.y + 'px' } },
                    h('div', { className: 'dbc-colmenu-title' }, objMenu.table.name),
                    h(
                      'div',
                      { className: 'dbc-colmenu-item', onClick: () => openTable(objMenu.table.name) },
                      h('span', { className: 'dbc-objname' }, '预览这张表'),
                    ),
                    h(
                      'div',
                      { className: 'dbc-colmenu-item', onClick: () => showKeys(objMenu.table) },
                      h('span', { className: 'dbc-objname' }, '查看主键与索引'),
                    ),
                  ),
                ]
              : null,
            // 主键 / 索引浮层
            keyPanel
              ? [
                  h('div', { key: 'kmask', className: 'dbc-colmenu-mask', onClick: () => setKeyPanel(null) }),
                  h(
                    'div',
                    { key: 'kpanel', className: 'dbc-keypanel' },
                    h(
                      'div',
                      { className: 'dbc-colmenu-title', style: { fontSize: '12px' } },
                      keyPanel.table + ' · 主键与索引',
                    ),
                    keyPanel.error
                      ? h('div', { className: 'dbc-notice error' }, keyPanel.error)
                      : h(
                          'div',
                          { className: 'dbc-keyrow' },
                          h('span', { className: 'dbc-builder-label' }, '主键'),
                          h(
                            'span',
                            { className: 'dbc-mono' },
                            keyPanel.pk.length > 0 ? keyPanel.pk.join(', ') : '（没有主键）',
                          ),
                        ),
                    keyPanel.indexes.length > 0
                      ? h(
                          'div',
                          { className: 'dbc-tablewrap', style: { maxHeight: '260px' } },
                          h(
                            'table',
                            { className: 'dbc-table' },
                            h('thead', null, h('tr', null, h('th', null, '索引名'), h('th', null, '唯一'), h('th', null, '列'))),
                            h(
                              'tbody',
                              null,
                              keyPanel.indexes.map((ix, i) =>
                                h(
                                  'tr',
                                  { key: i },
                                  h('td', { title: ix.name }, ix.name),
                                  h('td', { className: ix.unique ? null : 'dbc-cell-null' }, ix.unique ? '唯一' : '—'),
                                  h('td', { title: ix.cols.join(', ') }, ix.cols.join(', ')),
                                ),
                              ),
                            ),
                          ),
                        )
                      : keyPanel.error
                        ? null
                        : h('div', { className: 'dbc-mono dbc-muted', style: { fontSize: '11px' } }, '（没有索引）'),
                    h(
                      'div',
                      { className: 'dbc-row', style: { justifyContent: 'flex-end' } },
                      h(
                        'button',
                        { className: 'dbc-btn sm', onClick: () => openTable(keyPanel.table.split('.').pop()) },
                        '预览这张表',
                      ),
                      h('button', { className: 'dbc-btn sm', onClick: () => setKeyPanel(null) }, '关闭'),
                    ),
                  ),
                ]
              : null,
            ],
            )
        }

        // 驱动 / Python 状态条：数据浏览与 SQL 控制台共用顶部区域
        // 测试钩子：data-dbc="drivers-warning"（缺少驱动）、data-dbc="install-log"（失败日志）
        const missingDrivers = status && Array.isArray(status.pythonDriversMissing) ? status.pythonDriversMissing : []
        const bundledVersion =
          (status && status.bundledPython && status.bundledPython.version) || (status && status.pythonVersion) || '未知'
        const driverNotices = []
        if (status && status.pythonReady === false) {
          driverNotices.push(
            h(
              'div',
              { key: 'python-missing', className: 'dbc-notice error', 'data-dbc': 'drivers-error' },
              h(
                'span',
                { className: 'dbc-notice-text' },
                status.bundledPython
                  ? '没有可用的 Python：将使用 DSH 自带的 Python（版本 ' + bundledVersion + '）。'
                  : '没有找到可用的 Python 解释器。插件会自动使用 DSH 自带的 Python；若仍失败，请在插件「设置」里指定解释器路径。',
              ),
            ),
          )
        }
        if (status && status.pythonBundledOnly === true) {
          driverNotices.push(
            h(
              'div',
              { key: 'python-bundled', className: 'dbc-notice info', 'data-dbc': 'drivers-info' },
              h('span', { className: 'dbc-notice-text' }, '正在使用 DSH 自带的 Python（版本 ' + bundledVersion + '）。'),
            ),
          )
        }
        if (installing) {
          const libDir = status && status.driverLibDir ? String(status.driverLibDir) : ''
          driverNotices.push(
            h(
              'div',
              { key: 'drivers-installing', className: 'dbc-notice info', 'data-dbc': 'drivers-installing' },
              h('span', { className: 'dbc-notice-text' }, '正在安装数据库驱动（首次使用需联网，约 1-2 分钟）…'),
              libDir
                ? h(
                    'span',
                    {
                      className: 'dbc-muted',
                      style: { fontSize: '11px', wordBreak: 'break-all' },
                      'data-dbc': 'driver-lib-dir',
                    },
                    '安装目录：' + libDir,
                  )
                : null,
            ),
          )
        }
        if (missingDrivers.length > 0) {
          driverNotices.push(
            h(
              'div',
              { key: 'drivers-missing', className: 'dbc-notice warn', 'data-dbc': 'drivers-warning' },
              h(
                'span',
                { className: 'dbc-notice-text' },
                '缺少数据库驱动：' + missingDrivers.join('、') + '。首次使用需联网，点右侧「安装驱动」自动装。',
              ),
              h(
                'button',
                {
                  className: 'dbc-btn sm',
                  style: { flex: 'none' },
                  disabled: installing,
                  'data-dbc': 'install-drivers-btn',
                  onClick: installDrivers,
                },
                installing ? '安装中…' : '安装驱动',
              ),
            ),
          )
        }
        if (installNotice) {
          driverNotices.push(
            h(
              'div',
              {
                key: 'install-result',
                className: 'dbc-notice ' + (installNotice.kind === 'ok' ? 'ok' : 'error'),
                'data-dbc': installNotice.kind === 'ok' ? 'install-success' : 'install-error',
              },
              h('span', { className: 'dbc-notice-text' }, installNotice.text),
              h(
                'button',
                {
                  className: 'dbc-notice-x',
                  title: '关闭这条提示',
                  'aria-label': '关闭提示',
                  onClick: () => setInstallNotice(null),
                },
                '✕',
              ),
            ),
          )
          if (typeof installNotice.tail === 'string') {
            driverNotices.push(
              h(
                'details',
                { key: 'install-log-wrap', className: 'dbc-install-log', open: true },
                h('summary', { className: 'dbc-muted', style: { fontSize: '11px', cursor: 'pointer' } }, '安装日志（末尾 800 字符）'),
                h(
                  'pre',
                  {
                    className: 'dbc-mono',
                    'data-dbc': 'install-log',
                    style: { whiteSpace: 'pre-wrap', wordBreak: 'break-all', maxHeight: '220px', overflow: 'auto', margin: '6px 0 0' },
                  },
                  installNotice.tail || '（无日志输出）',
                ),
              ),
            )
          }
        }

        const tabs = [
          ['connections', '连接管理'],
          ['browse', '数据浏览'],
          ['sql', 'SQL 控制台'],
        ]

        return h(
          'div',
          {
            className: 'dbc-root',
            ref: rootRef,
            'data-dbc-theme': theme,
            onClick: (e) => {
              if (e.target === e.currentTarget) {
                setConnId('')
                setSelectedGroup('')
              }
            },
          },
          h(
            'div',
            { className: 'dbc-tabs', role: 'tablist' },
            tabs.map(([id, label]) =>
              h(
                'button',
                {
                  key: id,
                  type: 'button',
                  className: tab === id ? 'active' : '',
                  role: 'tab',
                  'aria-selected': tab === id,
                  onClick: () => setTab(id),
                },
                label,
              ),
            ),
          ),
          // 提示条：**占满宽度、文字左对齐**（位置固定，不会随内容长短左右漂移）
          error && tab !== 'sql'
            ? h(
                'div',
                { className: 'dbc-notice error' },
                h('span', { className: 'dbc-notice-text' }, error),
                h(
                  'button',
                  { className: 'dbc-notice-x', title: '关闭这条提示', 'aria-label': '关闭提示', onClick: () => setError('') },
                  '✕',
                ),
              )
            : null,
          notice && !error && tab !== 'sql'
            ? h(
                'div',
                { className: 'dbc-notice ' + (notice && typeof notice === 'object' ? notice.kind ?? 'info' : 'info') },
                h('span', { className: 'dbc-notice-text' }, notice && typeof notice === 'object' ? notice.text : notice),
                h(
                  'button',
                  { className: 'dbc-notice-x', title: '关闭这条提示', 'aria-label': '关闭提示', onClick: () => setNotice('') },
                  '✕',
                ),
              )
            : null,
          ...driverNotices,
          // 内容区：高度用实测值钉住，内部的 flex:1（结果区 / 数据预览）才能真正撑满
          h(
            'div',
            {
              ref: bodyRef,
              style: {
                display: 'flex',
                flexDirection: 'column',
                minHeight: 0,
                flex: '1 1 auto',
                height: bodyHeight > 0 ? bodyHeight + 'px' : undefined,
              },
            },
            (bodyOf[tab] ?? connectionsPage)(),
          ),
        )
      }

      /** 插件配置：界面状态是否持久化、是否按会话隔离。 */
      const UI_PREFS_KEY = 'dsh-db-console.uiPrefs'

      /** 读界面记忆开关（缺失或损坏时按开启处理）。 */
      function readUiPrefs() {
        try {
          const raw = window.localStorage.getItem(UI_PREFS_KEY)
          const prefs = raw ? JSON.parse(raw) : null
          return { persist: prefs?.persist !== false, perSession: prefs?.perSession !== false }
        } catch {
          return { persist: true, perSession: true }
        }
      }

      /** 写界面记忆开关；存不下就算了（下次读取回落到默认值）。 */
      function writeUiPrefs(prefs) {
        try {
          window.localStorage.setItem(UI_PREFS_KEY, JSON.stringify(prefs))
        } catch {
          // 隐私模式 / 配额满
        }
      }

      const CFG_ROW = { display: 'flex', alignItems: 'flex-start', gap: '8px', fontSize: '13px', lineHeight: 1.6, cursor: 'pointer' }
      const CFG_HINT = { opacity: 0.62, fontSize: '13px' }

      /**
       * 插件页「数据库控制台」的配置项：界面记忆。
       * 位置：DSH 侧栏 → 插件 → 已安装插件 → 数据库控制台 → 页面里的配置区（plugins.bundle.config）。
       */
      function PluginConfigPage() {
        const [prefs, setPrefs] = useState(readUiPrefs)
        const patch = (next) => {
          setPrefs(next)
          writeUiPrefs(next)
        }
        return h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
          h('div', { style: { fontSize: '13px', fontWeight: 600 } }, '界面记忆'),
          h(
            'div',
            { style: { ...CFG_HINT, lineHeight: 1.6 } },
            '本插件的界面状态（当前页签、选中的连接、编辑器与分隔条尺寸…）记在浏览器本地。',
          ),
          h(
            'label',
            { style: CFG_ROW },
            h('input', {
              type: 'checkbox',
              checked: prefs.persist,
              onChange: (e) => patch({ ...prefs, persist: e.target.checked }),
              style: { marginTop: '3px' },
            }),
            h(
              'span',
              null,
              '持久化',
              h('span', { style: CFG_HINT }, '：刷新/重开面板后仍是上次的样子；关掉则只在本次挂载内有效'),
            ),
          ),
          h(
            'label',
            { style: { ...CFG_ROW, opacity: prefs.persist ? 1 : 0.55 } },
            h('input', {
              type: 'checkbox',
              disabled: !prefs.persist,
              checked: prefs.perSession,
              onChange: (e) => patch({ ...prefs, perSession: e.target.checked }),
              style: { marginTop: '3px' },
            }),
            h(
              'span',
              null,
              '按会话隔离',
              h('span', { style: CFG_HINT }, '：每个会话各记一份；不勾则所有会话共用同一条记录'),
            ),
          ),
          h('div', { style: { ...CFG_HINT, marginTop: '2px' } }, '改完刷新数据库面板后生效。'),
        )
      }

      const name = '@nimoxie/dsh-db-console'
      const inject = ['slots', 'sidebarRightTabs']

      /** 页签类型 id；同时用作 slot 的 key。 */
      const TAB_ID = 'dsh-db-console'

      /**
       * 面板级错误边界：渲染抛错时 DSH 只会把这块留白，什么都看不到。
       * 这里把错误画在面板里，至少能看出是哪一句炸的（并写进 console）。
       */
      class PaneErrorBoundary extends react.Component {
        constructor(props) {
          super(props)
          this.state = { err: null }
        }
        static getDerivedStateFromError(err) {
          return { err }
        }
        componentDidCatch(err, info) {
          try {
            console.error('[dsh-db-console] panel render failed', err, info)
          } catch (e) {
            // console 不可用就算了
          }
          // 自愈：草稿/上次表单这类恢复态若本身有毒，清掉它们，下次刷新别再撞同一个坑
          try {
            const kill = []
            for (let i = 0; i < window.localStorage.length; i += 1) {
              const key = window.localStorage.key(i)
              if (key && /^dsh-db-console\.(draft:|editing)/.test(key)) kill.push(key)
            }
            kill.forEach((key) => window.localStorage.removeItem(key))
          } catch (e) {
            // localStorage 不可用就算了
          }
        }
        render() {
          if (!this.state.err) return this.props.children
          const message = String((this.state.err && this.state.err.message) || this.state.err)
          return h(
            'div',
            { className: 'dbc-root', 'data-dbc-theme': readHostTheme() },
            h('div', { className: 'dbc-notice error' }, '数据库面板渲染失败：' + message),
            h('div', { className: 'dbc-muted' }, '刷新页面重试；持续出现就把这句话发给作者（完整堆栈在控制台）。'),
          )
        }
      }

      /** 页签标题：图标 + 名字。 */
      function TabTitle() {
        return h('span', { className: 'dbc-tab-title' }, h(DbIcon, { size: 16 }), h('span', null, '数据库'))
      }

      function apply(ctx) {
        ctx.effect(() => {
          const el = document.createElement('style')
          el.setAttribute('data-plugin', 'dsh-db-console')
          el.textContent = CSS + UNIFY_CSS
          document.head.appendChild(el)
          return () => el.remove()
        }, 'dsh-db-console: styles')
        // 插件页的配置项：DSH 侧栏 → 插件 → 已安装插件 → 数据库控制台。
        // key 必须是组合包名；组合包详情页在读到自己有配置时才会渲染这一段（view 固定为 'page'）。
        ctx.effect(
          () =>
            ctx.slots.inject('plugins.bundle.config', () =>
              ctx.slots.register({ name: 'plugins.bundle.config', key: name }, PluginConfigPage),
            ),
          'dsh-db-console: plugin config',
        )

        // 注册到 DSH 内置右侧栏（不再依赖第三方 dsh-better-sidebar）：
        //   sidebarRightTabs.register  声明页签类型，definition.guide 会自动在「开始」页生成入口卡
        //   slots.register             页签正文与标题
        ctx.effect(
          () =>
            ctx.sidebarRightTabs.register({
              id: TAB_ID,
              kind: TAB_ID,
              priority: 'builtin',
              title: () => '数据库',
              guide: [
                {
                  id: 'db-console',
                  order: 120,
                  title: () => '数据库控制台',
                  description: () => '连接管理、数据浏览与 SQL 控制台',
                  icon: (props) => h(DbIcon, { size: props?.size ?? 18 }),
                },
              ],
            }),
          'dsh-db-console: tab type',
        )

        ctx.effect(
          () =>
            ctx.slots.inject('sidebar.right.pane.tab', () =>
              ctx.slots.register(
                { name: 'sidebar.right.pane.tab', key: TAB_ID },
                (props) =>
                  h(PaneErrorBoundary, null, h(DbConsole, { scope: props?.scope ?? {}, sessionId: props?.sessionId ?? '', ctx })),
              ),
            ),
          'dsh-db-console: tab body',
        )

        ctx.effect(
          () =>
            ctx.slots.inject('sidebar.right.pane.tab.title', () =>
              ctx.slots.register({ name: 'sidebar.right.pane.tab.title', key: TAB_ID }, TabTitle),
            ),
          'dsh-db-console: tab title',
        )
      }

      module.exports = { apply, inject, name }
      return module.exports
    }
  }

  window.__ModuleLoader__.load({
    id: '@nimoxie/dsh-db-console',
    factory: makeFactory(),
  })
})()
