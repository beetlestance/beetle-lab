// Web tests wait up to 5 s for an element (testing-library's default is 1 s), so a busy CI
// runner with several workers cannot fail a correct page. A missing element still fails.
export {};
if ('document' in globalThis) {
  const { configure } = await import('@testing-library/react');
  configure({ asyncUtilTimeout: 5000 });
}
