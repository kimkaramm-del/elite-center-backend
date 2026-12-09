import 'package:material_ui/material_ui.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:elite_center/theme.dart';
import 'package:elite_center/widgets/responsive_layout.dart';

void main() {
  test('light theme uses beige and burgundy brand colors', () {
    final theme = buildEliteTheme();

    expect(theme.scaffoldBackgroundColor, const Color(0xFFF5EBDD));
    expect(theme.textTheme.bodyLarge?.color, const Color(0xFF401221));
    expect(theme.colorScheme.primary, const Color(0xFF7B1230));
    expect(theme.colorScheme.secondary, const Color(0xFFC9AD83));
    expect(theme.colorScheme.onSurfaceVariant, const Color(0xFF78665F));
    expect(theme.cardTheme.color, const Color(0xFFFFFCF6));
  });

  testWidgets('brand accents retain the panel highlight in dark mode', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: buildEliteDarkTheme(),
        home: const Scaffold(
          body: Column(
            children: [
              SectionLabel('القسم'),
              DataPill(icon: Icons.circle, label: 'شارة'),
            ],
          ),
        ),
      ),
    );

    expect(
      tester.widget<Text>(find.text('القسم')).style?.color,
      const Color(0xFFC9AD83),
    );
    expect(
      tester.widget<Icon>(find.byIcon(Icons.circle)).color,
      const Color(0xFFC9AD83),
    );
  });

  test('responsive grid columns adapt to width and text scale', () {
    expect(responsiveGridColumnCount(335, 1), 2);
    expect(responsiveGridColumnCount(335, 1.6), 1);
    expect(responsiveGridColumnCount(720, 1), 3);
    expect(responsiveGridColumnCount(1400, 1), 6);
  });
}
