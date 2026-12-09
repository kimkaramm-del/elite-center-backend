import 'package:material_ui/material_ui.dart';

abstract final class EliteColors {
  static const ink = Color(0xFF401221);
  static const wine = Color(0xFF7B1230);
  static const wineLight = Color(0xFFA63853);
  static const deepWine = Color(0xFF4F0A1E);
  static const gold = Color(0xFFC9AD83);
  static const goldPale = Color(0xFFF2E6D3);
  static const paper = Color(0xFFF5EBDD);
  static const surface = Color(0xFFFFFCF6);
  static const muted = Color(0xFF78665F);
  static const line = Color(0xFFE6D8C5);
  static const inputLine = Color(0xFFE6D8C5);
  static const tabLine = Color(0xFFE6D8C5);
  static const tabText = Color(0xFF78665F);
  static const secondarySurface = Color(0xFFF0E4D3);
  static const green = Color(0xFF39735F);
  static const greenSurface = Color(0xFFEAF4EF);
  static const red = Color(0xFFB94D55);
  static const redSurface = Color(0xFFFBEAEC);
  static const redText = Color(0xFF8E3038);
}

ThemeData buildEliteTheme() {
  final scheme =
      ColorScheme.fromSeed(
        seedColor: EliteColors.wine,
        primary: EliteColors.wine,
        secondary: EliteColors.gold,
        tertiary: EliteColors.green,
        surface: EliteColors.surface,
        error: EliteColors.red,
      ).copyWith(
        outline: EliteColors.line,
        outlineVariant: EliteColors.line,
        surfaceContainerLow: EliteColors.secondarySurface,
        surfaceContainer: EliteColors.paper,
        onSurface: EliteColors.ink,
        onSurfaceVariant: EliteColors.muted,
      );

  return ThemeData(
    useMaterial3: true,
    pageTransitionsTheme: const PageTransitionsTheme(
      builders: {
        TargetPlatform.android: ZoomPageTransitionsBuilder(
          allowSnapshotting: true,
        ),
      },
    ),
    fontFamily: 'Noto Sans Arabic',
    colorScheme: scheme,
    scaffoldBackgroundColor: EliteColors.paper,
    visualDensity: VisualDensity.standard,
    appBarTheme: const AppBarTheme(
      backgroundColor: EliteColors.paper,
      foregroundColor: EliteColors.ink,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      scrolledUnderElevation: 0,
      centerTitle: false,
      titleTextStyle: TextStyle(
        color: EliteColors.ink,
        fontSize: 17,
        fontWeight: FontWeight.w600,
      ),
    ),
    cardTheme: CardThemeData(
      color: EliteColors.surface,
      elevation: 0,
      shadowColor: Colors.transparent,
      margin: EdgeInsets.zero,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(16),
        side: const BorderSide(color: EliteColors.line),
      ),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: EliteColors.surface,
      contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 15),
      hintStyle: const TextStyle(color: EliteColors.muted),
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(14),
        borderSide: const BorderSide(color: EliteColors.inputLine),
      ),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(14),
        borderSide: const BorderSide(color: EliteColors.inputLine),
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(14),
        borderSide: const BorderSide(color: EliteColors.wine, width: 1.5),
      ),
      errorBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(14),
        borderSide: const BorderSide(color: EliteColors.red),
      ),
      focusedErrorBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(14),
        borderSide: const BorderSide(color: EliteColors.red, width: 1.5),
      ),
    ),
    textTheme: const TextTheme(
      headlineLarge: TextStyle(
        color: EliteColors.ink,
        fontSize: 32,
        fontWeight: FontWeight.w700,
        height: 1.3,
      ),
      headlineMedium: TextStyle(
        color: EliteColors.ink,
        fontSize: 26,
        fontWeight: FontWeight.w700,
        height: 1.35,
      ),
      headlineSmall: TextStyle(
        color: EliteColors.ink,
        fontSize: 23,
        fontWeight: FontWeight.w600,
        height: 1.35,
      ),
      titleLarge: TextStyle(
        color: EliteColors.ink,
        fontSize: 19,
        fontWeight: FontWeight.w600,
      ),
      titleMedium: TextStyle(
        color: EliteColors.ink,
        fontSize: 16,
        fontWeight: FontWeight.w600,
      ),
      titleSmall: TextStyle(
        color: EliteColors.ink,
        fontSize: 14,
        fontWeight: FontWeight.w600,
      ),
      bodyLarge: TextStyle(color: EliteColors.ink, fontSize: 15, height: 1.65),
      bodyMedium: TextStyle(
        color: EliteColors.muted,
        fontSize: 13,
        height: 1.6,
        fontWeight: FontWeight.w500,
      ),
      bodySmall: TextStyle(color: EliteColors.muted, fontSize: 12, height: 1.5),
      labelLarge: TextStyle(
        color: EliteColors.ink,
        fontSize: 14,
        fontWeight: FontWeight.w600,
      ),
      labelMedium: TextStyle(
        color: EliteColors.muted,
        fontSize: 12,
        fontWeight: FontWeight.w600,
      ),
      labelSmall: TextStyle(
        color: EliteColors.muted,
        fontSize: 11,
        fontWeight: FontWeight.w600,
      ),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        backgroundColor: EliteColors.wine,
        foregroundColor: Colors.white,
        minimumSize: const Size(0, 48),
        elevation: 0,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
        textStyle: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        foregroundColor: EliteColors.wine,
        minimumSize: const Size(0, 46),
        side: const BorderSide(color: EliteColors.line),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
        textStyle: const TextStyle(fontWeight: FontWeight.w600),
      ),
    ),
    textButtonTheme: TextButtonThemeData(
      style: TextButton.styleFrom(
        foregroundColor: EliteColors.wine,
        textStyle: const TextStyle(fontWeight: FontWeight.w600),
      ),
    ),
    navigationBarTheme: NavigationBarThemeData(
      height: 74,
      elevation: 0,
      backgroundColor: EliteColors.surface,
      surfaceTintColor: Colors.transparent,
      indicatorColor: EliteColors.goldPale,
      labelTextStyle: WidgetStateProperty.resolveWith((states) {
        final selected = states.contains(WidgetState.selected);
        return TextStyle(
          color: selected ? EliteColors.wine : EliteColors.muted,
          fontSize: 11,
          fontWeight: selected ? FontWeight.w800 : FontWeight.w600,
        );
      }),
      iconTheme: WidgetStateProperty.resolveWith((states) {
        final selected = states.contains(WidgetState.selected);
        return IconThemeData(
          color: selected ? EliteColors.wine : EliteColors.muted,
          size: selected ? 23 : 21,
        );
      }),
    ),
    dividerTheme: const DividerThemeData(
      color: EliteColors.line,
      space: 1,
      thickness: 1,
    ),
    snackBarTheme: SnackBarThemeData(
      behavior: SnackBarBehavior.floating,
      backgroundColor: EliteColors.ink,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
    ),
    bottomSheetTheme: const BottomSheetThemeData(
      backgroundColor: EliteColors.paper,
      surfaceTintColor: Colors.transparent,
      showDragHandle: true,
    ),
  );
}

ThemeData buildEliteDarkTheme() {
  const ink = Color(0xFFF7EEF1);
  const surface = Color(0xFF24171C);
  const muted = Color(0xFFCAB6BE);
  const line = Color(0xFF4B353D);
  final scheme =
      ColorScheme.fromSeed(
        seedColor: EliteColors.wine,
        brightness: Brightness.dark,
        primary: EliteColors.goldPale,
        secondary: EliteColors.gold,
        tertiary: EliteColors.green,
        surface: surface,
        error: EliteColors.red,
      ).copyWith(
        outline: line,
        outlineVariant: line,
        onSurface: ink,
        onSurfaceVariant: muted,
      );
  final base = buildEliteTheme();
  return base.copyWith(
    brightness: Brightness.dark,
    colorScheme: scheme,
    scaffoldBackgroundColor: const Color(0xFF171013),
    textTheme: base.textTheme.apply(bodyColor: ink, displayColor: ink),
    appBarTheme: base.appBarTheme.copyWith(
      backgroundColor: const Color(0xFF171013),
      foregroundColor: ink,
      titleTextStyle: const TextStyle(
        color: ink,
        fontSize: 17,
        fontWeight: FontWeight.w600,
        fontFamily: 'Noto Sans Arabic',
      ),
    ),
    cardTheme: base.cardTheme.copyWith(
      color: surface,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(16),
        side: const BorderSide(color: line),
      ),
    ),
  );
}

class TechnicalBackdrop extends StatelessWidget {
  const TechnicalBackdrop({
    required this.child,
    this.borderRadius = const BorderRadius.all(Radius.circular(28)),
    super.key,
  });

  final Widget child;
  final BorderRadius borderRadius;

  @override
  Widget build(BuildContext context) => ClipRRect(
    borderRadius: borderRadius,
    child: Stack(
      children: [
        Positioned.fill(
          child: const DecoratedBox(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: AlignmentDirectional.topStart,
                end: AlignmentDirectional.bottomEnd,
                colors: [EliteColors.wine, EliteColors.deepWine],
              ),
            ),
          ),
        ),
        PositionedDirectional(
          top: -70,
          end: -62,
          child: Container(
            width: 190,
            height: 190,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              border: Border.all(color: EliteColors.gold.withValues(alpha: .1)),
              color: Colors.white.withValues(alpha: .035),
            ),
          ),
        ),
        child,
      ],
    ),
  );
}

class HoverDepth extends StatefulWidget {
  const HoverDepth({
    required this.child,
    this.borderRadius = const BorderRadius.all(Radius.circular(22)),
    this.depth = 7,
    super.key,
  });

  final Widget child;
  final BorderRadius borderRadius;
  final double depth;

  @override
  State<HoverDepth> createState() => _HoverDepthState();
}

class _HoverDepthState extends State<HoverDepth> {
  bool _isPressed = false;
  double _tiltX = 0;
  double _tiltY = 0;

  void _resetTilt() {
    if (_tiltX == 0 && _tiltY == 0) return;
    setState(() {
      _tiltX = 0;
      _tiltY = 0;
    });
  }

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, constraints) {
      final reduceMotion = MediaQuery.disableAnimationsOf(context);
      final duration = reduceMotion
          ? Duration.zero
          : const Duration(milliseconds: 160);
      final pressed = !reduceMotion && _isPressed;
      return MouseRegion(
        onHover: (event) {
          if (reduceMotion ||
              _isPressed ||
              !constraints.maxWidth.isFinite ||
              constraints.maxWidth <= 0) {
            return;
          }
          final width = constraints.maxWidth;
          final height = constraints.maxHeight.isFinite
              ? constraints.maxHeight
              : 180.0;
          if (height <= 0) return;
          final horizontal = (event.localPosition.dx / width - .5)
              .clamp(-.5, .5)
              .toDouble();
          final vertical = (event.localPosition.dy / height - .5)
              .clamp(-.5, .5)
              .toDouble();
          final nextTiltX = -vertical * .045;
          final nextTiltY = horizontal * .045;
          if ((nextTiltX - _tiltX).abs() < .002 &&
              (nextTiltY - _tiltY).abs() < .002) {
            return;
          }
          setState(() {
            _tiltX = nextTiltX;
            _tiltY = nextTiltY;
          });
        },
        onExit: (_) => _resetTilt(),
        child: Listener(
          onPointerDown: (_) => setState(() {
            _isPressed = true;
            _tiltX = 0;
            _tiltY = 0;
          }),
          onPointerUp: (_) => setState(() => _isPressed = false),
          onPointerCancel: (_) => setState(() => _isPressed = false),
          child: AnimatedContainer(
            duration: duration,
            curve: Curves.easeOutCubic,
            transform: Matrix4.identity()
              ..setEntry(3, 2, .0012)
              ..rotateX(pressed ? -.012 : _tiltX)
              ..rotateY(pressed ? .012 : _tiltY)
              ..scaleByDouble(
                pressed ? .985 : 1.0,
                pressed ? .985 : 1.0,
                1.0,
                1.0,
              ),
            transformAlignment: Alignment.center,
            decoration: BoxDecoration(
              borderRadius: widget.borderRadius,
              border: Border.all(
                color: EliteColors.gold.withValues(alpha: pressed ? .28 : .13),
              ),
              boxShadow: [
                BoxShadow(
                  color: EliteColors.deepWine.withValues(
                    alpha: pressed ? .04 : .065,
                  ),
                  blurRadius:
                      10 + widget.depth.clamp(1.0, 16.0).toDouble() * .55,
                  offset: Offset(
                    0,
                    3 + widget.depth.clamp(1.0, 16.0).toDouble() * .18,
                  ),
                ),
                BoxShadow(
                  color: EliteColors.gold.withValues(
                    alpha: pressed ? .11 : .055,
                  ),
                  blurRadius: 18,
                  spreadRadius: -7,
                ),
              ],
            ),
            child: ClipRRect(
              borderRadius: widget.borderRadius,
              child: Stack(
                fit: StackFit.passthrough,
                children: [
                  widget.child,
                  Positioned.fill(
                    child: IgnorePointer(
                      child: DecoratedBox(
                        decoration: BoxDecoration(
                          borderRadius: widget.borderRadius,
                          border: Border.all(
                            color: Colors.white.withValues(
                              alpha: pressed ? .22 : .14,
                            ),
                          ),
                          gradient: LinearGradient(
                            begin: Alignment.topCenter,
                            end: Alignment.bottomCenter,
                            colors: [
                              Colors.white.withValues(alpha: .075),
                              Colors.transparent,
                              EliteColors.gold.withValues(alpha: .025),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      );
    },
  );
}

class PortalHero extends StatelessWidget {
  const PortalHero({
    required this.kicker,
    required this.title,
    required this.subtitle,
    required this.icon,
    super.key,
  });

  final String kicker;
  final String title;
  final String subtitle;
  final IconData icon;

  @override
  Widget build(BuildContext context) => HoverDepth(
    depth: 9,
    child: TechnicalBackdrop(
      child: Padding(
        padding: const EdgeInsets.all(19),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Container(
                  width: 43,
                  height: 43,
                  decoration: BoxDecoration(
                    color: Colors.white.withValues(alpha: .1),
                    borderRadius: BorderRadius.circular(15),
                    border: Border.all(
                      color: EliteColors.gold.withValues(alpha: .65),
                    ),
                  ),
                  child: Icon(icon, color: EliteColors.goldPale, size: 22),
                ),
                const Spacer(),
                const DataPill(
                  icon: Icons.lock_outline_rounded,
                  label: 'بوابة آمنة',
                  color: EliteColors.goldPale,
                ),
              ],
            ),
            const SizedBox(height: 17),
            SectionLabel(kicker),
            const SizedBox(height: 7),
            Text(
              title,
              style: Theme.of(
                context,
              ).textTheme.headlineSmall?.copyWith(color: Colors.white),
            ),
            const SizedBox(height: 5),
            Text(
              subtitle,
              style: Theme.of(
                context,
              ).textTheme.bodyMedium?.copyWith(color: Colors.white70),
            ),
          ],
        ),
      ),
    ),
  );
}

class SectionLabel extends StatelessWidget {
  const SectionLabel(this.label, {super.key});

  final String label;

  @override
  Widget build(BuildContext context) => Text(
    label,
    style: Theme.of(context).textTheme.labelSmall?.copyWith(
      color: EliteColors.gold,
      fontWeight: FontWeight.w600,
    ),
  );
}

class InlineMessage extends StatelessWidget {
  const InlineMessage(this.message, {this.isError = false, super.key});

  final String message;
  final bool isError;

  @override
  Widget build(BuildContext context) => Container(
    width: double.infinity,
    padding: const EdgeInsets.all(14),
    decoration: BoxDecoration(
      color: isError ? EliteColors.redSurface : EliteColors.greenSurface,
      borderRadius: BorderRadius.circular(14),
      border: Border.all(
        color: (isError ? EliteColors.red : EliteColors.green).withValues(
          alpha: .2,
        ),
      ),
    ),
    child: Text(
      message,
      style: Theme.of(context).textTheme.bodyMedium?.copyWith(
        color: isError ? EliteColors.redText : EliteColors.green,
      ),
    ),
  );
}

class DataPill extends StatelessWidget {
  const DataPill({
    required this.icon,
    required this.label,
    this.color = EliteColors.gold,
    super.key,
  });

  final IconData icon;
  final String label;
  final Color color;

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 8),
    decoration: BoxDecoration(
      color: color.withValues(alpha: .1),
      borderRadius: BorderRadius.circular(12),
      border: Border.all(color: color.withValues(alpha: .2)),
    ),
    child: Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(icon, size: 14, color: color),
        const SizedBox(width: 6),
        Text(
          label,
          style: Theme.of(
            context,
          ).textTheme.labelSmall?.copyWith(color: color, fontSize: 11),
        ),
      ],
    ),
  );
}

class PageHeading extends StatelessWidget {
  const PageHeading({
    required this.kicker,
    required this.title,
    this.subtitle,
    super.key,
  });

  final String kicker;
  final String title;
  final String? subtitle;

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      SectionLabel(kicker),
      const SizedBox(height: 7),
      Text(title, style: Theme.of(context).textTheme.headlineMedium),
      if (subtitle != null) ...[
        const SizedBox(height: 8),
        Text(subtitle!, style: Theme.of(context).textTheme.bodyMedium),
      ],
    ],
  );
}
