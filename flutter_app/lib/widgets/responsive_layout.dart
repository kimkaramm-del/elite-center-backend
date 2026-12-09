int responsiveGridColumnCount(double width, double textScale) {
  final scale = textScale.clamp(1.0, 2.0);
  if (width < 600) return scale >= 1.35 ? 1 : 2;
  if (width < 1000) return scale >= 1.35 ? 2 : 3;
  return scale >= 1.35 ? 4 : 6;
}
