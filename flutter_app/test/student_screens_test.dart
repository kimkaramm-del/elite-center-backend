import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:elite_center/data/api_client.dart';
import 'package:elite_center/data/community_feed_source.dart';
import 'package:elite_center/screens/student_screens.dart';
import 'package:elite_center/theme.dart';

void main() {
  testWidgets('reloads when switching directly between students', (
    tester,
  ) async {
    final source = _FakeCommunityFeedSource(
      postResponses: [
        Future.value(_feed('post-a', 'Private post by student A')),
        Future.value(_feed('post-b', 'Private post by student B')),
      ],
      mineResponses: [
        {
          'items': [
            {'id': 'post-a'},
          ],
        },
        {
          'items': [
            {'id': 'post-b'},
          ],
        },
      ],
    );

    await tester.pumpWidget(
      _app(student: _student('subscription-a'), source: source),
    );
    await tester.pumpAndSettle();
    expect(find.text('Private post by student A'), findsOneWidget);

    await tester.pumpWidget(
      _app(student: _student('subscription-b'), source: source),
    );
    await tester.pumpAndSettle();

    expect(source.postCalls, 2);
    expect(find.text('Private post by student B'), findsOneWidget);
    expect(find.text('Private post by student A'), findsNothing);
  });

  testWidgets('ignores an earlier student’s delayed feed response', (
    tester,
  ) async {
    final studentAResponse = Completer<JsonMap>();
    final studentBResponse = Completer<JsonMap>();
    final source = _FakeCommunityFeedSource(
      postResponses: [studentAResponse.future, studentBResponse.future],
      mineResponses: [
        {'items': []},
      ],
    );

    await tester.pumpWidget(
      _app(student: _student('subscription-a'), source: source),
    );
    await tester.pump();
    await tester.pumpWidget(
      _app(student: _student('subscription-b'), source: source),
    );
    await tester.pump();

    studentBResponse.complete(_feed('post-b', 'Current post by student B'));
    await tester.pumpAndSettle();
    studentAResponse.complete(_feed('post-a', 'Stale post by student A'));
    await tester.pumpAndSettle();

    expect(find.text('Current post by student B'), findsOneWidget);
    expect(find.text('Stale post by student A'), findsNothing);
  });

  testWidgets('clears signed-out Feed state and restores each account on login', (
    tester,
  ) async {
    final delayedStudentA = Completer<JsonMap>();
    final studentAReLogin = _feed(
      'post-a',
      'Restored post by student A',
      isLiked: true,
      isSaved: true,
      reactionCount: 1,
    );
    final source = _FakeCommunityFeedSource(
      postResponses: [
        delayedStudentA.future,
        Future.value(_feed('post-b', 'Current post by student B')),
        Future.value(studentAReLogin),
      ],
      mineResponses: [
        {'items': []},
        {'items': []},
      ],
    );

    await tester.pumpWidget(
      _app(student: _student('subscription-a'), source: source),
    );
    await tester.pump();
    await tester.pumpWidget(_app(student: null, source: source));
    expect(find.text('Restored post by student A'), findsNothing);
    await tester.pumpWidget(
      _app(student: _student('subscription-b'), source: source),
    );
    await tester.pump();
    delayedStudentA.complete(
      _feed('post-a', 'Stale post by student A'),
    );
    await tester.pumpAndSettle();

    expect(find.text('Current post by student B'), findsOneWidget);
    expect(find.text('Stale post by student A'), findsNothing);
    expect(find.byIcon(Icons.favorite_border_rounded), findsOneWidget);

    await tester.pumpWidget(
      _app(student: _student('subscription-a'), source: source),
    );
    await tester.pumpAndSettle();
    expect(find.text('Restored post by student A'), findsOneWidget);
    expect(find.byIcon(Icons.favorite_rounded), findsOneWidget);
    expect(find.byIcon(Icons.bookmark_rounded), findsOneWidget);
  });

  testWidgets('ignores a delayed reaction response after switching students', (
    tester,
  ) async {
    final reactionResponse = Completer<JsonMap>();
    final source = _FakeCommunityFeedSource(
      postResponses: [
        Future.value(_feed('post-a', 'Private post by student A')),
        Future.value(_feed('post-b', 'Private post by student B')),
      ],
      mineResponses: [
        {'items': []},
        {'items': []},
      ],
      reactionResponses: [reactionResponse.future],
    );

    await tester.pumpWidget(
      _app(student: _student('subscription-a'), source: source),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.byIcon(Icons.favorite_border_rounded));
    await tester.pump();

    expect(source.reactionCalls, 1);
    await tester.pumpWidget(
      _app(student: _student('subscription-b'), source: source),
    );
    await tester.pumpAndSettle();
    reactionResponse.complete({'reactionCount': 20, 'isLiked': true});
    await tester.pumpAndSettle();

    expect(find.text('Private post by student B'), findsOneWidget);
    expect(find.byIcon(Icons.favorite_border_rounded), findsOneWidget);
    expect(find.text('20'), findsNothing);
  });
}

Widget _app({required JsonMap? student, required CommunityFeedSource source}) {
  return MaterialApp(
    theme: buildEliteTheme(),
    home: FeedScreen(student: student, onLogin: () {}, source: source),
  );
}

JsonMap _student(String subscriptionId) => {
  'subscriptionId': subscriptionId,
  'studentName': subscriptionId,
  'role': 'student',
};

JsonMap _feed(
  String id,
  String text, {
  bool isLiked = false,
  bool isSaved = false,
  int reactionCount = 0,
}) => {
  'items': [
    {
      'id': id,
      'text': text,
      'createdAt': '2026-01-01T00:00:00.000Z',
      'author': {'studentName': 'Synthetic Student', 'grade': 'Grade 10'},
      'reactionCount': reactionCount,
      'isLiked': isLiked,
      'isSaved': isSaved,
      'comments': [],
      'commentCount': 0,
    },
  ],
  'nextCursor': null,
};

class _FakeCommunityFeedSource implements CommunityFeedSource {
  _FakeCommunityFeedSource({
    required this.postResponses,
    required this.mineResponses,
    this.reactionResponses = const [],
  });

  final List<Future<JsonMap>> postResponses;
  final List<JsonMap> mineResponses;
  final List<Future<JsonMap>> reactionResponses;
  int postCalls = 0;
  int reactionCalls = 0;
  int _mineCalls = 0;

  @override
  Future<JsonMap> posts({int cursor = 0}) => postResponses[postCalls++];

  @override
  Future<JsonMap> mine() async => mineResponses[_mineCalls++];

  @override
  Future<JsonMap> react(String id) {
    reactionCalls += 1;
    return reactionResponses[reactionCalls - 1];
  }

  @override
  Future<JsonMap> bookmark(String id) async => {'isSaved': true};
}
