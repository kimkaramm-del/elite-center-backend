import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../data/api_client.dart';
import '../theme.dart';
import '../widgets/education_widgets.dart' as education;
import '../widgets/responsive_layout.dart';
import 'auth_screens.dart';

class HomeScreen extends StatefulWidget {
  const HomeScreen({
    required this.student,
    required this.onOpenStudentArea,
    required this.onOpenCatalog,
    super.key,
  });

  final JsonMap? student;
  final VoidCallback onOpenStudentArea;
  final VoidCallback onOpenCatalog;

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  late Future<_HomeData> _data;
  final _searchController = TextEditingController();
  String _searchQuery = '';

  @override
  void initState() {
    super.initState();
    _data = _load();
  }

  Future<_HomeData> _load({bool forceRefresh = false}) async {
    JsonMap catalog = <String, dynamic>{
      'settings': <String, dynamic>{},
      'grades': <dynamic>[],
    };
    List<JsonMap> news = <JsonMap>[];
    Object? catalogError;
    Object? newsError;
    final catalogFuture = EliteApi.instance
        .catalog(forceRefresh: forceRefresh)
        .then<JsonMap>(
          (value) => value,
          onError: (Object error) {
            catalogError = error;
            return catalog;
          },
        );
    final newsFuture = EliteApi.instance
        .news(forceRefresh: forceRefresh)
        .then<JsonMap>(
          (value) => value,
          onError: (Object error) {
            newsError = error;
            return <String, dynamic>{'items': <dynamic>[]};
          },
        );
    final results = await Future.wait<JsonMap>([catalogFuture, newsFuture]);
    catalog = results[0];
    news = asJsonList(asJsonMap(results[1])['items']);
    return _HomeData(catalog, news, catalogError, newsError);
  }

  Future<void> _refresh() async {
    final next = _load(forceRefresh: true);
    setState(() => _data = next);
    await next;
  }

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => FutureBuilder<_HomeData>(
    future: _data,
    builder: (context, snapshot) {
      if (snapshot.hasError) {
        return _HomeFailure(
          message: snapshot.error is ApiException
              ? (snapshot.error! as ApiException).message
              : 'تعذر تحميل بيانات المركز.',
          onRetry: _refresh,
        );
      }
      if (!snapshot.hasData) {
        return ListView(
          padding: EdgeInsets.fromLTRB(20, 24, 20, 30),
          children: const [education.ShimmerLoadingList(itemCount: 4)],
        );
      }
      final data = snapshot.data!;
      final grades = collapseBaccalaureateGrades(
        asJsonList(data.catalog['grades']),
      );
      final visibleGrades = grades.where(_matchesGrade).toList();
      final settings = asJsonMap(data.catalog['settings']);
      if (grades.isEmpty && data.catalogError != null) {
        return _HomeFailure(
          message: data.catalogError is ApiException
              ? (data.catalogError! as ApiException).message
              : 'تعذر تحميل بيانات المركز.',
          onRetry: _refresh,
        );
      }
      final subjects = grades.fold<int>(
        0,
        (total, grade) => total + asJsonList(grade['subjects']).length,
      );
      final textScale = MediaQuery.textScalerOf(
        context,
      ).scale(1).clamp(1.0, 1.6);
      final teachers = <String>{};
      for (final grade in grades) {
        for (final subject in asJsonList(grade['subjects'])) {
          teachers.addAll(
            (subject['teachers'] as List? ?? const []).whereType<String>(),
          );
        }
      }
      return RefreshIndicator(
        color: EliteColors.wine,
        onRefresh: _refresh,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(20, 12, 20, 30),
          children: [
            HoverDepth(
              depth: 12,
              borderRadius: BorderRadius.circular(26),
              child: _WelcomeHeader(
                centerName: settings['centerName'] as String? ?? 'مركز النخبة',
                student: widget.student,
                onOpenStudentArea: widget.onOpenStudentArea,
              ),
            ),
            const SizedBox(height: 22),
            _SystemStatus(
              label: settings['tagline'] as String? ?? 'منصة تعليمية متكاملة',
            ),
            const SizedBox(height: 28),
            Row(
              children: [
                Expanded(
                  child: PageHeading(
                    kicker: 'المسار الدراسي',
                    title:
                        settings['homeTitle'] as String? ?? 'اختر صفّك الدراسي',
                    subtitle:
                        settings['homeSubtitle'] as String? ??
                        'مدرسون متخصصون، محتوى واضح، وخطوات تعلم منظمة.',
                  ),
                ),
              ],
            ),
            const SizedBox(height: 18),
            HoverDepth(
              depth: 5,
              borderRadius: BorderRadius.circular(18),
              child: _StatStrip(
                grades: grades.length,
                subjects: subjects,
                teachers: teachers.length,
              ),
            ),
            const SizedBox(height: 24),
            _SectionRow(
              title: 'المراحل الدراسية',
              caption: 'اختر صفك للاطلاع على المواد',
              actionLabel: 'عرض الكل',
              onAction: widget.onOpenCatalog,
            ),
            const SizedBox(height: 12),
            education.SearchField(
              controller: _searchController,
              onChanged: (value) => setState(() => _searchQuery = value),
              hintText: 'ابحث عن صفك أو مادتك',
            ),
            const SizedBox(height: 12),
            if (grades.isEmpty)
              const _EmptyCard(message: 'لا توجد صفوف دراسية متاحة حالياً.')
            else if (visibleGrades.isEmpty)
              const _EmptyCard(
                message:
                    'لم نعثر على صف أو مادة بهذا الاسم. جرّب البحث بكلمة أخرى.',
              )
            else
              GridView.builder(
                itemCount: visibleGrades.length,
                shrinkWrap: true,
                physics: const NeverScrollableScrollPhysics(),
                gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
                  crossAxisCount: responsiveGridColumnCount(
                    MediaQuery.sizeOf(context).width - 40,
                    textScale,
                  ),
                  mainAxisSpacing: 12,
                  crossAxisSpacing: 12,
                  childAspectRatio: 1 / textScale,
                ),
                itemBuilder: (context, index) => education.StaggeredReveal(
                  index: index,
                  child: _GradeCard(grade: visibleGrades[index], index: index),
                ),
              ),
            const SizedBox(height: 28),
            _SectionRow(
              title: 'من أخبار المركز',
              caption: 'تحديثات وإعلانات تعليمية',
            ),
            const SizedBox(height: 12),
            if (data.news.isEmpty)
              data.newsError == null
                  ? const _EmptyCard(message: 'ستظهر أخبار المركز الجديدة هنا.')
                  : _SectionError(
                      message: 'تعذر تحميل الأخبار الآن.',
                      onRetry: _refresh,
                    )
            else
              ...data.news.take(3).map((item) => _NewsCard(item: item)),
            const SizedBox(height: 22),
            _JoinCard(
              isSignedIn: widget.student != null,
              onTap: widget.student != null
                  ? widget.onOpenStudentArea
                  : () => Navigator.of(context).push(
                      MaterialPageRoute<JsonMap>(
                        builder: (_) => const RegistrationScreen(),
                      ),
                    ),
            ),
            if ((settings['contactText'] as String? ?? '').isNotEmpty) ...[
              const SizedBox(height: 20),
              Text(
                settings['contactText'] as String,
                textAlign: TextAlign.center,
                style: Theme.of(context).textTheme.bodyMedium,
              ),
              const SizedBox(height: 10),
              Wrap(
                alignment: WrapAlignment.center,
                spacing: 8,
                runSpacing: 8,
                children: [
                  if ((settings['contactPhone'] as String? ?? '')
                      .trim()
                      .isNotEmpty)
                    OutlinedButton.icon(
                      onPressed: () => _launchConfigured(
                        context,
                        'tel:${_normalizePhone(settings['contactPhone'] as String)}',
                      ),
                      icon: const Icon(Icons.phone_outlined),
                      label: const Text('اتصال'),
                    ),
                  if ((settings['contactTelegram'] as String? ?? '')
                      .trim()
                      .isNotEmpty)
                    OutlinedButton.icon(
                      onPressed: () => _launchConfigured(
                        context,
                        _normalizeTelegram(
                          settings['contactTelegram'] as String,
                        ),
                      ),
                      icon: const Icon(Icons.telegram),
                      label: const Text('تيليغرام'),
                    ),
                ],
              ),
            ],
          ],
        ),
      );
    },
  );

  bool _matchesGrade(JsonMap grade) {
    final query = _searchQuery.trim().toLowerCase();
    if (query.isEmpty) return true;

    final searchableText = [
      grade['title'],
      grade['name'],
      grade['stage'],
      ...asJsonList(grade['subjects']).map((subject) => subject['name']),
      ...asJsonList(grade['bacVariants']).expand(
        (variant) => [
          variant['title'],
          variant['name'],
          ...asJsonList(variant['subjects']).map((subject) => subject['name']),
        ],
      ),
    ].whereType<String>().join(' ').toLowerCase();
    return searchableText.contains(query);
  }
}

String _normalizePhone(String phone) {
  final digits = phone.replaceAll(RegExp(r'[^\d+]'), '');
  if (digits.startsWith('+')) return digits;
  if (digits.startsWith('00963')) return '+${digits.substring(2)}';
  if (digits.startsWith('0') && digits.length >= 9) {
    return '+963${digits.substring(1)}';
  }
  return digits;
}

String _normalizeTelegram(String destination) {
  final value = destination.trim();
  if (value.startsWith('http://') ||
      value.startsWith('https://') ||
      value.startsWith('tg://')) {
    return value;
  }
  final username = value.replaceFirst(RegExp(r'^@'), '');
  return 'https://t.me/$username';
}

Future<void> _launchConfigured(BuildContext context, String target) async {
  final uri = Uri.tryParse(target);
  if (uri == null) {
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('جهة الاتصال غير صالحة حالياً.')),
      );
    }
    return;
  }
  final launched = await launchUrl(uri, mode: LaunchMode.externalApplication);
  if (!launched && context.mounted) {
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('تعذر فتح جهة الاتصال على هذا الجهاز.')),
    );
  }
}

class _HomeData {
  const _HomeData(this.catalog, this.news, this.catalogError, this.newsError);

  final JsonMap catalog;
  final List<JsonMap> news;
  final Object? catalogError;
  final Object? newsError;
}

List<JsonMap> collapseBaccalaureateGrades(List<JsonMap> grades) {
  final baccalaureateVariants = grades.where((grade) {
    final title = '${grade['title'] ?? grade['name'] ?? ''}';
    return title.contains('البكالوريا');
  }).toList();
  final baccalaureate = baccalaureateVariants.isEmpty
      ? null
      : baccalaureateVariants.first;
  final collapsed = grades.where((grade) {
    final title = '${grade['title'] ?? grade['name'] ?? ''}';
    return !title.contains('البكالوريا');
  }).toList();
  if (baccalaureateVariants.isEmpty) return collapsed;
  final subjects = <dynamic>[
    for (final variant in baccalaureateVariants)
      ...asJsonList(variant['subjects']),
  ];
  collapsed.add(<String, dynamic>{
    'id': baccalaureate?['id'] ?? 12,
    'name': 'البكالوريا',
    'title': 'البكالوريا',
    'stage': 'المرحلة الثانوية',
    'subjects': subjects,
    'bacVariants': baccalaureateVariants
        .map((grade) => Map<String, dynamic>.from(grade))
        .toList(),
  });
  return collapsed;
}

class _WelcomeHeader extends StatefulWidget {
  const _WelcomeHeader({
    required this.centerName,
    required this.student,
    required this.onOpenStudentArea,
  });

  final String centerName;
  final JsonMap? student;
  final VoidCallback onOpenStudentArea;

  @override
  State<_WelcomeHeader> createState() => _WelcomeHeaderState();
}

class _WelcomeHeaderState extends State<_WelcomeHeader>
    with SingleTickerProviderStateMixin {
  late final AnimationController _gridController = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 2800),
  );

  @override
  void initState() {
    super.initState();
    _gridController.repeat();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (MediaQuery.disableAnimationsOf(context)) {
      if (_gridController.isAnimating) _gridController.stop();
      if (_gridController.value != 0) _gridController.value = 0;
    } else if (!_gridController.isAnimating) {
      _gridController.repeat();
    }
  }

  @override
  void dispose() {
    _gridController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => DecoratedBox(
    decoration: BoxDecoration(
      gradient: const LinearGradient(
        begin: AlignmentDirectional.topStart,
        end: AlignmentDirectional.bottomEnd,
        colors: [EliteColors.wine, EliteColors.deepWine],
      ),
      borderRadius: BorderRadius.circular(26),
      boxShadow: [
        BoxShadow(
          color: EliteColors.deepWine.withValues(alpha: .18),
          blurRadius: 22,
          offset: const Offset(0, 10),
        ),
      ],
    ),
    child: ClipRRect(
      borderRadius: BorderRadius.circular(26),
      child: Stack(
        children: [
          Positioned.fill(
            child: AnimatedBuilder(
              animation: _gridController,
              builder: (context, _) => CustomPaint(
                painter: _ElectricalGridPainter(
                  progress: MediaQuery.disableAnimationsOf(context)
                      ? 0
                      : _gridController.value,
                ),
              ),
            ),
          ),
          Positioned.fill(
            child: IgnorePointer(
              child: AnimatedBuilder(
                animation: _gridController,
                builder: (context, _) {
                  final progress = MediaQuery.disableAnimationsOf(context)
                      ? .5
                      : _gridController.value;
                  return DecoratedBox(
                    decoration: BoxDecoration(
                      gradient: RadialGradient(
                        center: Alignment(
                          -.72 + progress * 1.44,
                          -.82 + progress * .38,
                        ),
                        radius: .96,
                        colors: [
                          Colors.white.withValues(alpha: .16),
                          EliteColors.gold.withValues(alpha: .075),
                          Colors.transparent,
                        ],
                        stops: const [0, .38, 1],
                      ),
                    ),
                  );
                },
              ),
            ),
          ),
          PositionedDirectional(
            end: -58,
            top: -72,
            child: Container(
              width: 190,
              height: 190,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: Colors.white.withValues(alpha: .045),
              ),
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 18, 20, 20),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Container(
                      width: 48,
                      height: 48,
                      padding: const EdgeInsets.all(5),
                      decoration: BoxDecoration(
                        color: Colors.white.withValues(alpha: .12),
                        borderRadius: BorderRadius.circular(16),
                        border: Border.all(
                          color: EliteColors.gold.withValues(alpha: .55),
                        ),
                      ),
                      child: ClipRRect(
                        borderRadius: BorderRadius.circular(11),
                        child: Image.asset(
                          'assets/elite-logo.webp',
                          fit: BoxFit.cover,
                          errorBuilder: (_, _, _) => const Icon(
                            Icons.school_rounded,
                            color: EliteColors.gold,
                            size: 28,
                          ),
                        ),
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            widget.centerName,
                            style: Theme.of(context).textTheme.titleMedium
                                ?.copyWith(color: Colors.white),
                          ),
                          const SizedBox(height: 3),
                          Text(
                            'تعليم • متابعة • إنجاز',
                            style: Theme.of(context).textTheme.bodySmall
                                ?.copyWith(
                                  color: EliteColors.goldPale,
                                  fontWeight: FontWeight.w500,
                                ),
                          ),
                        ],
                      ),
                    ),
                    IconButton.filledTonal(
                      onPressed: widget.onOpenStudentArea,
                      tooltip: widget.student == null
                          ? 'تسجيل الدخول'
                          : 'مساحة الطالب',
                      style: IconButton.styleFrom(
                        backgroundColor: Colors.white.withValues(alpha: .12),
                        foregroundColor: Colors.white,
                      ),
                      icon: Icon(
                        widget.student == null
                            ? Icons.person_outline_rounded
                            : Icons.space_dashboard_rounded,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 18),
                LayoutBuilder(
                  builder: (context, constraints) {
                    final compact = constraints.maxWidth < 350;
                    return Row(
                      crossAxisAlignment: CrossAxisAlignment.center,
                      children: [
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                widget.student == null
                                    ? 'رحلتك التعليمية\nتبدأ بخطوة.'
                                    : 'أهلاً بعودتك،\n${widget.student?['studentName'] ?? 'طالبنا العزيز'}',
                                maxLines: 3,
                                overflow: TextOverflow.ellipsis,
                                style: Theme.of(context)
                                    .textTheme
                                    .headlineMedium
                                    ?.copyWith(
                                      color: Colors.white,
                                      fontSize: compact ? 21 : 25,
                                      height: 1.25,
                                    ),
                              ),
                              if (widget.student != null &&
                                  widget.student!['performancePercentile'] is num) ...[
                                const SizedBox(height: 7),
                                DataPill(
                                  icon: Icons.emoji_events_outlined,
                                  label:
                                      'أفَضَل من ${(widget.student!['performancePercentile'] as num).round()}٪ من طلاب الصف',
                                  color: EliteColors.goldPale,
                                ),
                              ],
                              const SizedBox(height: 8),
                              Text(
                                'اكتشف صفك وموادك، وتابع كل ما يساعدك على التقدم.',
                                style: Theme.of(context)
                                    .textTheme
                                    .bodyMedium
                                    ?.copyWith(
                                      color: Colors.white70,
                                      fontSize: compact ? 11 : 12,
                                    ),
                              ),
                              const SizedBox(height: 14),
                              FilledButton.icon(
                                onPressed: widget.onOpenStudentArea,
                                icon: const Icon(Icons.arrow_back_rounded, size: 18),
                                label: Text(
                                  widget.student == null
                                      ? 'دخول الطالب'
                                      : 'مساحة الطالب',
                                ),
                                style: FilledButton.styleFrom(
                                  backgroundColor: Colors.white,
                                  foregroundColor: EliteColors.wine,
                                  minimumSize: const Size(0, 44),
                                  padding: const EdgeInsets.symmetric(horizontal: 14),
                                  textStyle: const TextStyle(
                                    fontWeight: FontWeight.w600,
                                    fontSize: 13,
                                  ),
                                ),
                              ),
                            ],
                          ),
                        ),
                        SizedBox(width: compact ? 2 : 7),
                        SizedBox(
                          width: compact ? 94 : 126,
                          height: 142,
                          child: ExcludeSemantics(
                            child: AnimatedBuilder(
                              animation: _gridController,
                              builder: (context, _) => CustomPaint(
                                painter: _LearningScenePainter(
                                  progress: MediaQuery.disableAnimationsOf(context)
                                      ? 0
                                      : _gridController.value,
                                ),
                              ),
                            ),
                          ),
                        ),
                      ],
                    );
                  },
                ),
              ],
            ),
          ),
          Positioned.fill(
            child: IgnorePointer(
              child: DecoratedBox(
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(26),
                  border: Border.all(
                    color: Colors.white.withValues(alpha: .13),
                  ),
                  gradient: LinearGradient(
                    begin: Alignment.topCenter,
                    end: Alignment.bottomCenter,
                    colors: [
                      Colors.white.withValues(alpha: .055),
                      Colors.transparent,
                      EliteColors.deepWine.withValues(alpha: .045),
                    ],
                    stops: const [0, .48, 1],
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    ),
  );
}

class _ElectricalGridPainter extends CustomPainter {
  const _ElectricalGridPainter({required this.progress});

  final double progress;

  @override
  void paint(Canvas canvas, Size size) {
    final gridPaint = Paint()
      ..color = EliteColors.goldPale.withValues(alpha: .075)
      ..strokeWidth = .7;
    const spacing = 32.0;
    for (double x = -spacing; x < size.width + spacing; x += spacing) {
      canvas.drawLine(Offset(x, 0), Offset(x, size.height), gridPaint);
    }
    for (double y = 0; y < size.height + spacing; y += spacing) {
      canvas.drawLine(Offset(0, y), Offset(size.width, y), gridPaint);
    }

    final circuitPaint = Paint()
      ..color = EliteColors.goldPale.withValues(alpha: .20)
      ..strokeWidth = 1.1
      ..style = PaintingStyle.stroke;
    final paths = [
      Offset(size.width * .08, size.height * .36),
      Offset(size.width * .28, size.height * .36),
      Offset(size.width * .28, size.height * .62),
      Offset(size.width * .52, size.height * .62),
      Offset(size.width * .52, size.height * .28),
      Offset(size.width * .86, size.height * .28),
    ];
    final path = Path()..moveTo(paths.first.dx, paths.first.dy);
    for (final point in paths.skip(1)) {
      path.lineTo(point.dx, point.dy);
    }
    canvas.drawPath(path, circuitPaint);

    final pulseDistance = (progress * (size.width * 1.1)).clamp(
      0.0,
      size.width * 1.1,
    );
    final pulseOffset = Offset(paths.first.dx + pulseDistance, paths.first.dy);
    final pulsePaint = Paint()
      ..color = EliteColors.goldPale.withValues(alpha: .82)
      ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 5);
    canvas.drawCircle(pulseOffset, 3.2, pulsePaint);

    for (final point in [paths[1], paths[3], paths[5]]) {
      canvas.drawCircle(
        point,
        2.2,
        Paint()..color = EliteColors.goldPale.withValues(alpha: .60),
      );
    }
  }

  @override
  bool shouldRepaint(covariant _ElectricalGridPainter oldDelegate) =>
      oldDelegate.progress != progress;
}

class _LearningScenePainter extends CustomPainter {
  const _LearningScenePainter({required this.progress});

  final double progress;

  @override
  void paint(Canvas canvas, Size size) {
    final scaleX = size.width / 150;
    final scaleY = size.height / 150;
    canvas.save();
    canvas.scale(scaleX, scaleY);

    final drift = math.sin(progress * math.pi * 2) * 3.2;
    final shadowPaint = Paint()
      ..color = Colors.black.withValues(alpha: .22)
      ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 9);
    canvas.drawOval(
      Rect.fromLTWH(12, 118 + drift * .2, 128, 19),
      shadowPaint,
    );

    // Layered wine cover gives the open book a visible 3D base.
    _polygon(canvas, const [
      Offset(9, 70),
      Offset(72, 81),
      Offset(72, 132),
      Offset(10, 118),
    ], EliteColors.deepWine);
    _polygon(canvas, const [
      Offset(72, 81),
      Offset(139, 67),
      Offset(137, 116),
      Offset(72, 132),
    ], EliteColors.wine);

    canvas.save();
    canvas.translate(0, drift);
    _polygon(canvas, const [
      Offset(13, 61),
      Offset(72, 73),
      Offset(72, 121),
      Offset(13, 108),
    ], EliteColors.surface, shadow: true);
    _polygon(canvas, const [
      Offset(72, 73),
      Offset(135, 59),
      Offset(135, 108),
      Offset(72, 121),
    ], const Color(0xFFFFF8E9), shadow: true);

    final pageLine = Paint()
      ..color = EliteColors.gold.withValues(alpha: .45)
      ..strokeWidth = 1;
    for (var index = 0; index < 4; index++) {
      final y = 81.0 + index * 8;
      canvas.drawLine(Offset(23, y), Offset(64, y + 8), pageLine);
      canvas.drawLine(Offset(81, y + 8), Offset(124, y), pageLine);
    }
    canvas.drawLine(
      const Offset(72, 73),
      const Offset(72, 121),
      Paint()
        ..color = EliteColors.gold
        ..strokeWidth = 2.1,
    );
    canvas.restore();

    // Floating study tiles.
    _tile(canvas, const Rect.fromLTWH(8, 24, 34, 34), 'π', -0.13);
    _tile(canvas, const Rect.fromLTWH(105, 13, 36, 34), 'A+', 0.10);
    _tile(canvas, const Rect.fromLTWH(119, 88, 25, 25), '✦', 0.08, small: true);

    // A slender golden pencil hovering above the pages.
    canvas.save();
    canvas.translate(111, 63 + drift * .45);
    canvas.rotate(.48);
    final pencilRect = RRect.fromRectAndRadius(
      const Rect.fromLTWH(-4, -34, 8, 68),
      const Radius.circular(4),
    );
    canvas.drawRRect(
      pencilRect,
      Paint()
        ..shader = const LinearGradient(
          colors: [Color(0xFF9A6B37), Color(0xFFF2D59A), Color(0xFFA36C39)],
        ).createShader(const Rect.fromLTWH(-4, -34, 8, 68)),
    );
    _polygon(canvas, const [
      Offset(-3.5, 33),
      Offset(3.5, 33),
      Offset(0, 42),
    ], const Color(0xFFEAD2A8));
    canvas.restore();

    _spark(canvas, const Offset(52, 18), 2.2);
    _spark(canvas, Offset(91, 126 + drift * .3), 1.8);
    _spark(canvas, const Offset(18, 91), 1.5);
    canvas.restore();
  }

  void _polygon(
    Canvas canvas,
    List<Offset> points,
    Color color, {
    bool shadow = false,
  }) {
    final path = Path()..moveTo(points.first.dx, points.first.dy);
    for (final point in points.skip(1)) {
      path.lineTo(point.dx, point.dy);
    }
    path.close();
    final paint = Paint()..color = color;
    if (shadow) canvas.drawShadow(path, Colors.black.withValues(alpha: .18), 5, true);
    canvas.drawPath(path, paint);
  }

  void _tile(
    Canvas canvas,
    Rect rect,
    String label,
    double angle, {
    bool small = false,
  }) {
    canvas.save();
    canvas.translate(rect.center.dx, rect.center.dy);
    canvas.rotate(angle);
    final tile = RRect.fromRectAndRadius(
      Rect.fromCenter(center: Offset.zero, width: rect.width, height: rect.height),
      const Radius.circular(9),
    );
    canvas.drawRRect(
      tile,
      Paint()
        ..color = Colors.white.withValues(alpha: .13)
        ..style = PaintingStyle.fill,
    );
    canvas.drawRRect(
      tile,
      Paint()
        ..color = EliteColors.goldPale.withValues(alpha: .62)
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1,
    );
    final painter = TextPainter(
      text: TextSpan(
        text: label,
        style: TextStyle(
          color: small ? const Color(0xFFB8DFC9) : EliteColors.goldPale,
          fontSize: small ? 13 : 17,
          fontWeight: FontWeight.w800,
        ),
      ),
      textDirection: TextDirection.ltr,
    )..layout();
    painter.paint(canvas, Offset(-painter.width / 2, -painter.height / 2));
    canvas.restore();
  }

  void _spark(Canvas canvas, Offset position, double radius) {
    canvas.drawCircle(
      position,
      radius * 2.2,
      Paint()
        ..color = EliteColors.goldPale.withValues(alpha: .16)
        ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 3),
    );
    canvas.drawCircle(position, radius, Paint()..color = EliteColors.goldPale);
  }

  @override
  bool shouldRepaint(covariant _LearningScenePainter oldDelegate) =>
      oldDelegate.progress != progress;
}

class _SystemStatus extends StatelessWidget {
  const _SystemStatus({required this.label});

  final String label;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 11),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: EliteColors.line),
      ),
      child: Row(
        children: [
          Container(
            width: 8,
            height: 8,
            decoration: BoxDecoration(
              color: EliteColors.gold,
              shape: BoxShape.circle,
              boxShadow: [
                BoxShadow(
                  color: EliteColors.gold.withValues(alpha: .3),
                  blurRadius: 7,
                  spreadRadius: 1,
                ),
              ],
            ),
          ),
          const SizedBox(width: 9),
          Expanded(
            child: Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                color: EliteColors.ink,
                fontSize: 11,
              ),
            ),
          ),
          const SizedBox(width: 8),
        ],
      ),
    );
  }
}

class _StatStrip extends StatelessWidget {
  const _StatStrip({
    required this.grades,
    required this.subjects,
    required this.teachers,
  });

  final int grades;
  final int subjects;
  final int teachers;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(vertical: 15),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: EliteColors.line),
      ),
      child: Row(
        children: [
          _StatItem(
            icon: Icons.school_outlined,
            value: '$grades',
            label: 'صفوف',
          ),
          const _Divider(),
          _StatItem(
            icon: Icons.auto_stories_outlined,
            value: '$subjects',
            label: 'مادة',
          ),
          const _Divider(),
          _StatItem(
            icon: Icons.workspace_premium_outlined,
            value: '$teachers',
            label: 'مدرس',
          ),
        ],
      ),
    );
  }
}

class _StatItem extends StatelessWidget {
  const _StatItem({
    required this.icon,
    required this.value,
    required this.label,
  });

  final IconData icon;
  final String value;
  final String label;

  @override
  Widget build(BuildContext context) {
    return Expanded(
      child: Column(
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(icon, size: 15, color: EliteColors.gold),
              const SizedBox(width: 5),
              Text(
                value,
                style: Theme.of(context).textTheme.titleLarge?.copyWith(
                  color: EliteColors.wine,
                  fontSize: 20,
                ),
              ),
            ],
          ),
          const SizedBox(height: 3),
          Text(
            label,
            style: Theme.of(context).textTheme.bodyMedium?.copyWith(
              fontSize: 10,
              fontWeight: FontWeight.w600,
            ),
          ),
        ],
      ),
    );
  }
}

class _Divider extends StatelessWidget {
  const _Divider();

  @override
  Widget build(BuildContext context) =>
      Container(width: 1, height: 34, color: EliteColors.line);
}

class _SectionRow extends StatelessWidget {
  const _SectionRow({
    required this.title,
    required this.caption,
    this.actionLabel,
    this.onAction,
  });

  final String title;
  final String caption;
  final String? actionLabel;
  final VoidCallback? onAction;

  @override
  Widget build(BuildContext context) => education.SectionHeader(
    title: title,
    subtitle: caption,
    actionLabel: actionLabel,
    onAction: onAction,
  );
}

class _GradeCard extends StatelessWidget {
  const _GradeCard({required this.grade, required this.index});

  final JsonMap grade;
  final int index;

  @override
  Widget build(BuildContext context) {
    final subjects = asJsonList(grade['subjects']);
    return HoverDepth(
      depth: 7,
      borderRadius: BorderRadius.circular(19),
      child: Material(
        color: Colors.white,
        borderRadius: BorderRadius.circular(19),
        child: InkWell(
          borderRadius: BorderRadius.circular(19),
          onTap: () {
            final variants = asJsonList(grade['bacVariants']);
            showModalBottomSheet<void>(
              context: context,
              isScrollControlled: true,
              backgroundColor: EliteColors.paper,
              builder: (_) => variants.isEmpty
                  ? _GradeDetails(grade: grade)
                  : _BaccalaureateDetails(variants: variants),
            );
          },
          child: Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(19),
              gradient: LinearGradient(
                begin: AlignmentDirectional.topStart,
                end: AlignmentDirectional.bottomEnd,
                colors: [
                  Colors.white,
                  EliteColors.surface,
                  EliteColors.goldPale.withValues(alpha: .24),
                ],
                stops: const [0, .72, 1],
              ),
              border: Border.all(
                color: EliteColors.gold.withValues(alpha: .28),
              ),
              boxShadow: [
                BoxShadow(
                  color: EliteColors.wine.withValues(alpha: .035),
                  blurRadius: 16,
                  offset: const Offset(0, 6),
                ),
                BoxShadow(
                  color: EliteColors.gold.withValues(alpha: .07),
                  blurRadius: 16,
                  spreadRadius: -8,
                ),
              ],
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Container(
                      width: 40,
                      height: 40,
                      padding: const EdgeInsets.all(2),
                      decoration: BoxDecoration(
                        color: EliteColors.paper,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: EliteColors.line),
                      ),
                      child: Container(
                        alignment: Alignment.center,
                        decoration: BoxDecoration(
                          color: EliteColors.wine,
                          borderRadius: BorderRadius.circular(9),
                        ),
                        child: Text(
                          '${grade['id'] ?? ''}',
                          style: TextStyle(
                            color: EliteColors.goldPale,
                            fontSize: 16,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                      ),
                    ),
                    const Spacer(),
                    Icon(
                      Icons.arrow_outward_rounded,
                      size: 16,
                      color: EliteColors.muted,
                    ),
                  ],
                ),
                const SizedBox(height: 16),
                Hero(
                  tag: 'grade-title-${grade['id']}',
                  child: Material(
                    color: Colors.transparent,
                    child: Text(
                      grade['title'] as String? ??
                          grade['name'] as String? ??
                          '',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                  ),
                ),
                const SizedBox(height: 4),
                Text(
                  '${grade['stage'] ?? ''}  •  ${subjects.length} مواد',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(
                    context,
                  ).textTheme.bodyMedium?.copyWith(fontSize: 10),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _GradeDetails extends StatelessWidget {
  const _GradeDetails({required this.grade});

  final JsonMap grade;

  @override
  Widget build(BuildContext context) {
    final subjects = asJsonList(grade['subjects']);
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(20, 18, 20, 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Center(
              child: Container(
                width: 38,
                height: 4,
                margin: const EdgeInsets.only(bottom: 20),
                decoration: BoxDecoration(
                  color: EliteColors.line,
                  borderRadius: BorderRadius.circular(8),
                ),
              ),
            ),
            const SectionLabel('المسار الدراسي'),
            const SizedBox(height: 6),
            Hero(
              tag: 'grade-title-${grade['id']}',
              child: Material(
                color: Colors.transparent,
                child: Text(
                  grade['title'] as String? ?? '',
                  style: Theme.of(context).textTheme.headlineMedium,
                ),
              ),
            ),
            const SizedBox(height: 4),
            Text(
              grade['stage'] as String? ?? '',
              style: Theme.of(context).textTheme.bodyMedium,
            ),
            const SizedBox(height: 16),
            Flexible(
              child: ListView.separated(
                shrinkWrap: true,
                itemCount: subjects.length,
                separatorBuilder: (_, _) => const SizedBox(height: 8),
                itemBuilder: (context, index) =>
                    _SubjectRow(subject: subjects[index]),
              ),
            ),
            const SizedBox(height: 12),
            SizedBox(
              width: double.infinity,
              child: FilledButton.icon(
                onPressed: () => Navigator.of(context).push(
                  MaterialPageRoute<void>(
                    builder: (_) =>
                        RegistrationScreen(initialGradeId: grade['id'] as int?),
                  ),
                ),
                icon: const Icon(Icons.app_registration_rounded),
                label: const Text('التسجيل لهذا الصف'),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _BaccalaureateDetails extends StatelessWidget {
  const _BaccalaureateDetails({required this.variants});

  final List<JsonMap> variants;

  @override
  Widget build(BuildContext context) => SafeArea(
    child: Padding(
      padding: const EdgeInsets.fromLTRB(20, 18, 20, 24),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Center(
            child: Container(
              width: 38,
              height: 4,
              margin: const EdgeInsets.only(bottom: 20),
              decoration: BoxDecoration(
                color: EliteColors.line,
                borderRadius: BorderRadius.circular(8),
              ),
            ),
          ),
          const SectionLabel('البكالوريا'),
          const SizedBox(height: 6),
          Text('اختر الفرع', style: Theme.of(context).textTheme.headlineMedium),
          const SizedBox(height: 14),
          for (final variant in variants) ...[
            Card(
              clipBehavior: Clip.antiAlias,
              child: InkWell(
                onTap: () => showModalBottomSheet<void>(
                  context: context,
                  isScrollControlled: true,
                  backgroundColor: EliteColors.paper,
                  builder: (_) => _GradeDetails(grade: variant),
                ),
                child: Padding(
                  padding: const EdgeInsets.all(14),
                  child: Row(
                    children: [
                      Container(
                        width: 46,
                        height: 46,
                        decoration: BoxDecoration(
                          color: EliteColors.gold.withValues(alpha: .16),
                          borderRadius: BorderRadius.circular(15),
                        ),
                        child: Icon(
                          '${variant['title']}'.contains('الأدبي')
                              ? Icons.menu_book_rounded
                              : Icons.science_outlined,
                          color: EliteColors.wine,
                          size: 24,
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              variant['title'] as String? ??
                                  variant['name'] as String? ??
                                  'البكالوريا',
                              style: Theme.of(context).textTheme.titleMedium,
                            ),
                            const SizedBox(height: 3),
                            Text(
                              '${asJsonList(variant['subjects']).length} مواد',
                              style: Theme.of(context).textTheme.bodySmall,
                            ),
                          ],
                        ),
                      ),
                      const Icon(
                        Icons.chevron_left_rounded,
                        color: EliteColors.muted,
                      ),
                    ],
                  ),
                ),
              ),
            ),
            const SizedBox(height: 8),
          ],
        ],
      ),
    ),
  );
}

class _SubjectRow extends StatelessWidget {
  const _SubjectRow({required this.subject});

  final JsonMap subject;

  @override
  Widget build(BuildContext context) {
    return HoverDepth(
      borderRadius: BorderRadius.circular(16),
      depth: 3,
      child: Container(
        padding: const EdgeInsets.all(13),
        decoration: BoxDecoration(
          color: Colors.white,
          borderRadius: BorderRadius.circular(16),
          border: Border.all(color: EliteColors.line),
        ),
        child: Row(
          children: [
            Container(
              width: 39,
              height: 39,
              decoration: BoxDecoration(
                color: EliteColors.wine.withValues(alpha: .08),
                borderRadius: BorderRadius.circular(13),
              ),
              child: Icon(
                Icons.auto_stories_outlined,
                color: EliteColors.wine,
                size: 19,
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    subject['name'] as String? ?? '',
                    style: Theme.of(context).textTheme.titleMedium,
                  ),
                  Text(
                    (subject['teachers'] as List? ?? const []).join('، '),
                    style: Theme.of(context).textTheme.bodyMedium,
                  ),
                ],
              ),
            ),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 7),
              decoration: BoxDecoration(
                color: EliteColors.gold.withValues(alpha: .12),
                borderRadius: BorderRadius.circular(12),
              ),
              child: Text(
                '${subject['price'] ?? '—'} ${subject['currency'] ?? ''}',
                textDirection: TextDirection.ltr,
                style: TextStyle(
                  color: EliteColors.wine,
                  fontWeight: FontWeight.w600,
                  fontSize: 11,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _NewsCard extends StatelessWidget {
  const _NewsCard({required this.item});

  final JsonMap item;

  @override
  Widget build(BuildContext context) => HoverDepth(
    borderRadius: BorderRadius.circular(20),
    depth: 4,
    child: Card(
      margin: const EdgeInsets.only(bottom: 9),
      child: Padding(
        padding: const EdgeInsets.all(15),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Container(
              width: 38,
              height: 38,
              decoration: BoxDecoration(
                color: EliteColors.gold.withValues(alpha: .15),
                borderRadius: BorderRadius.circular(13),
              ),
              child: Icon(
                Icons.campaign_outlined,
                color: EliteColors.wine,
                size: 20,
              ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    item['title'] as String? ?? 'إعلان جديد',
                    style: Theme.of(context).textTheme.titleMedium,
                  ),
                  const SizedBox(height: 3),
                  Text(
                    item['summary'] as String? ??
                        item['description'] as String? ??
                        '',
                    maxLines: 3,
                    overflow: TextOverflow.ellipsis,
                    style: Theme.of(context).textTheme.bodyMedium,
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    ),
  );
}

class _JoinCard extends StatelessWidget {
  const _JoinCard({required this.isSignedIn, required this.onTap});

  final bool isSignedIn;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => HoverDepth(
    borderRadius: BorderRadius.circular(22),
    depth: 7,
    child: Container(
      padding: const EdgeInsets.all(18),
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topRight,
          end: Alignment.bottomLeft,
          colors: [
            EliteColors.gold.withValues(alpha: .19),
            EliteColors.goldPale.withValues(alpha: .08),
          ],
        ),
        borderRadius: BorderRadius.circular(22),
        border: Border.all(color: EliteColors.gold.withValues(alpha: .3)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const SectionLabel('خطوتك القادمة'),
          const SizedBox(height: 8),
          Text(
            isSignedIn ? 'مساحتك الدراسية بانتظارك' : 'ابدأ رحلتك التعليمية',
            style: Theme.of(context).textTheme.titleLarge,
          ),
          const SizedBox(height: 4),
          Text(
            isSignedIn
                ? 'تابع إعلاناتك ونتائجك وتواصل مع مجتمع الطلاب.'
                : 'أرسل طلب تسجيل واختر الصف والمواد المناسبة لك.',
            style: Theme.of(context).textTheme.bodyMedium,
          ),
          const SizedBox(height: 13),
          SizedBox(
            width: double.infinity,
            child: FilledButton.icon(
              onPressed: onTap,
              icon: const Icon(Icons.arrow_back_rounded, size: 18),
              label: Text(isSignedIn ? 'مساحة الطالب' : 'طلب تسجيل'),
            ),
          ),
        ],
      ),
    ),
  );
}

class _EmptyCard extends StatelessWidget {
  const _EmptyCard({required this.message});

  final String message;

  @override
  Widget build(BuildContext context) => Card(
    child: education.EmptyStatePlaceholder(
      icon: Icons.school_outlined,
      title: 'لا توجد بيانات حالياً',
      message: message,
    ),
  );
}

class _SectionError extends StatelessWidget {
  const _SectionError({required this.message, required this.onRetry});

  final String message;
  final Future<void> Function() onRetry;

  @override
  Widget build(BuildContext context) => Card(
    child: Padding(
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            message,
            textAlign: TextAlign.center,
            style: Theme.of(context).textTheme.bodyMedium,
          ),
          const SizedBox(height: 8),
          OutlinedButton(
            onPressed: onRetry,
            child: const Text('إعادة المحاولة'),
          ),
        ],
      ),
    ),
  );
}

class _HomeFailure extends StatelessWidget {
  const _HomeFailure({required this.message, required this.onRetry});

  final String message;
  final Future<void> Function() onRetry;

  @override
  Widget build(BuildContext context) => Center(
    child: Padding(
      padding: const EdgeInsets.all(28),
      child: education.ErrorBanner(message: message, onRetry: onRetry),
    ),
  );
}

class _TeacherCard extends StatelessWidget {
  const _TeacherCard({required this.name, required this.subjects});

  final String name;
  final Set<String> subjects;

  @override
  Widget build(BuildContext context) => Card(
    child: Padding(
      padding: const EdgeInsets.all(14),
      child: Row(
        children: [
          Container(
            width: 48,
            height: 48,
            padding: const EdgeInsets.all(2),
            decoration: const BoxDecoration(
              shape: BoxShape.circle,
              gradient: LinearGradient(
                colors: [EliteColors.goldPale, EliteColors.gold],
              ),
            ),
            child: CircleAvatar(
              backgroundColor: EliteColors.wine,
              foregroundColor: EliteColors.goldPale,
              child: Text(
                name.characters.first,
                style: const TextStyle(fontWeight: FontWeight.w600),
              ),
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(name, style: Theme.of(context).textTheme.titleMedium),
                const SizedBox(height: 3),
                Text(
                  subjects.join('، '),
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.bodyMedium,
                ),
              ],
            ),
          ),
          const SizedBox(width: 8),
          DataPill(
            icon: Icons.menu_book_outlined,
            label: '${subjects.length}',
            color: EliteColors.wine,
          ),
        ],
      ),
    ),
  );
}

class CatalogScreen extends StatefulWidget {
  const CatalogScreen({super.key});

  @override
  State<CatalogScreen> createState() => _CatalogScreenState();
}

class _CatalogScreenState extends State<CatalogScreen> {
  late Future<JsonMap> _catalog;
  final _searchController = TextEditingController();
  String _search = '';
  String? _stage;

  @override
  void initState() {
    super.initState();
    _catalog = EliteApi.instance.catalog();
  }

  Future<void> _reloadCatalog() async {
    final next = EliteApi.instance.catalog(forceRefresh: true);
    setState(() => _catalog = next);
    await next;
  }

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => FutureBuilder<JsonMap>(
    future: _catalog,
    builder: (context, snapshot) {
      if (snapshot.hasError) {
        return Center(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: education.ErrorBanner(
              message: snapshot.error is ApiException
                  ? (snapshot.error! as ApiException).message
                  : 'تعذر تحميل المواد.',
              onRetry: _reloadCatalog,
            ),
          ),
        );
      }
      if (!snapshot.hasData) {
        return ListView(
          padding: EdgeInsets.all(20),
          children: const [education.ShimmerLoadingList(itemCount: 5)],
        );
      }
      final grades = collapseBaccalaureateGrades(
        asJsonList(snapshot.data!['grades']),
      );
      final filteredGrades = grades.where((grade) {
        final stage = grade['stage'] as String? ?? '';
        if (_stage != null && stage != _stage) return false;
        if (_search.isEmpty) return true;
        final query = _search.toLowerCase();
        final subjects = asJsonList(grade['subjects']);
        final text = [
          grade['title'],
          grade['name'],
          grade['stage'],
          ...subjects.expand(
            (subject) => [
              subject['name'],
              ...((subject['teachers'] as List? ?? const [])
                  .whereType<String>()),
            ],
          ),
        ].whereType<String>().join(' ').toLowerCase();
        return text.contains(query);
      }).toList();
      final teachers = <String, Set<String>>{};
      for (final grade in grades) {
        for (final subject in asJsonList(grade['subjects'])) {
          for (final teacher
              in (subject['teachers'] as List? ?? const [])
                  .whereType<String>()) {
            teachers
                .putIfAbsent(teacher, () => <String>{})
                .add(subject['name'] as String? ?? '');
          }
        }
      }
      final filteredTeachers = teachers.entries.where((entry) {
        if (_search.isEmpty) return true;
        final query = _search.toLowerCase();
        return entry.key.toLowerCase().contains(query) ||
            entry.value.any((subject) => subject.toLowerCase().contains(query));
      }).toList();
      return DefaultTabController(
        length: 2,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Padding(
              padding: EdgeInsets.fromLTRB(20, 14, 20, 12),
              child: PageHeading(
                kicker: 'دليل المواد',
                title: 'المواد والمدرسون',
                subtitle: 'استكشف المسارات التعليمية واختر ما يناسبك.',
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 0, 20, 13),
              child: Container(
                padding: const EdgeInsets.all(15),
                decoration: BoxDecoration(
                  gradient: const LinearGradient(
                    begin: Alignment.topRight,
                    end: Alignment.bottomLeft,
                    colors: [EliteColors.wine, EliteColors.deepWine],
                  ),
                  borderRadius: BorderRadius.circular(20),
                  boxShadow: [
                    BoxShadow(
                      color: EliteColors.deepWine.withValues(alpha: .13),
                      blurRadius: 16,
                      offset: const Offset(0, 7),
                    ),
                  ],
                ),
                child: Row(
                  children: [
                    const Icon(
                      Icons.account_tree_outlined,
                      color: EliteColors.goldPale,
                      size: 23,
                    ),
                    const SizedBox(width: 11),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            'دليلك الدراسي',
                            style: Theme.of(context).textTheme.titleSmall
                                ?.copyWith(color: Colors.white),
                          ),
                          const SizedBox(height: 3),
                          Text(
                            '${grades.length} صفوف  •  ${teachers.length} مدرسين',
                            style: Theme.of(context).textTheme.bodySmall
                                ?.copyWith(
                                  color: EliteColors.goldPale,
                                  fontWeight: FontWeight.w500,
                                ),
                          ),
                        ],
                      ),
                    ),
                    const Icon(
                      Icons.auto_awesome_outlined,
                      color: EliteColors.gold,
                      size: 19,
                    ),
                  ],
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 0, 20, 10),
              child: Row(
                children: [
                  Expanded(
                    child: education.SearchField(
                      controller: _searchController,
                      hintText: 'ابحث عن مادة أو مدرس',
                      onChanged: (value) =>
                          setState(() => _search = value.trim()),
                    ),
                  ),
                  const SizedBox(width: 8),
                  PopupMenuButton<String?>(
                    tooltip: 'تصفية المرحلة',
                    icon: const Icon(Icons.tune_rounded),
                    onSelected: (value) => setState(() => _stage = value),
                    itemBuilder: (_) => [
                      const PopupMenuItem<String?>(
                        value: null,
                        child: Text('كل المراحل'),
                      ),
                      ...grades
                          .map((grade) => grade['stage'] as String?)
                          .whereType<String>()
                          .toSet()
                          .map(
                            (stage) =>
                                PopupMenuItem(value: stage, child: Text(stage)),
                          ),
                    ],
                  ),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 20),
              child: DecoratedBox(
                decoration: BoxDecoration(
                  color: Colors.white,
                  borderRadius: BorderRadius.all(Radius.circular(14)),
                  border: Border.fromBorderSide(
                    BorderSide(color: EliteColors.tabLine),
                  ),
                ),
                child: Padding(
                  padding: EdgeInsets.all(4),
                  child: TabBar(
                    indicator: BoxDecoration(
                      color: EliteColors.wine,
                      borderRadius: BorderRadius.all(Radius.circular(10)),
                    ),
                    indicatorSize: TabBarIndicatorSize.tab,
                    labelColor: Colors.white,
                    unselectedLabelColor: EliteColors.tabText,
                    dividerColor: Colors.transparent,
                    labelStyle: TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w600,
                    ),
                    tabs: [
                      Tab(text: 'الصفوف والمواد'),
                      Tab(text: 'المدرسون'),
                    ],
                  ),
                ),
              ),
            ),
            Expanded(
              child: TabBarView(
                children: [
                  ListView.separated(
                    padding: const EdgeInsets.all(20),
                    itemCount: filteredGrades.isEmpty
                        ? 1
                        : filteredGrades.length,
                    separatorBuilder: (_, _) => const SizedBox(height: 10),
                    itemBuilder: (context, index) => filteredGrades.isEmpty
                        ? const education.EmptyStatePlaceholder(
                            icon: Icons.school_outlined,
                            title: 'لا توجد نتائج',
                            message: 'جرّب كلمة بحث أخرى أو أزل التصفية.',
                          )
                        : _GradeCard(
                            grade: filteredGrades[index],
                            index: index,
                          ),
                  ),
                  ListView.separated(
                    padding: const EdgeInsets.all(20),
                    itemCount: filteredTeachers.isEmpty
                        ? 1
                        : filteredTeachers.length,
                    separatorBuilder: (_, _) => const SizedBox(height: 10),
                    itemBuilder: (context, index) {
                      if (filteredTeachers.isEmpty) {
                        return const education.EmptyStatePlaceholder(
                          icon: Icons.person_search_outlined,
                          title: 'لا يوجد مدرسون مطابقون',
                          message: 'جرّب اسم المدرس أو المادة.',
                        );
                      }
                      final entry = filteredTeachers[index];
                      return _TeacherCard(
                        name: entry.key,
                        subjects: entry.value,
                      );
                    },
                  ),
                ],
              ),
            ),
          ],
        ),
      );
    },
  );
}
