// pdfjs-dist 的 legacy 构建没有随包提供 TS 类型入口，这里给个宽松声明，
// 运行期由组件内部按 any 使用（legacy 构建面向老浏览器，避免 ES2024 API 缺失）。
declare module 'pdfjs-dist/legacy/build/pdf.mjs' {
  const pdfjs: any;
  export = pdfjs;
}
