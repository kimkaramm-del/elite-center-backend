import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:elite_center/data/api_cache.dart';
import 'package:elite_center/data/api_client.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('persists and restores a cached API response', () async {
    SharedPreferences.setMockInitialValues({
      'elite-center:api-cache:/api/news': 'invalid json',
    });

    final cache = ApiCache.instance;
    expect(await cache.read('/api/news'), isNull);

    const payload = {
      'items': [
        {'title': 'خبر'},
      ],
    };
    await cache.write('/api/catalog', payload);

    final cached = await cache.read('/api/catalog');
    expect(cached?.payload, payload);
    expect(cached?.isFresh, isTrue);
    expect(cached?.isUsableOffline, isTrue);
  });

  test('authenticated request dedupe keys include the student session', () {
    final uri = Uri.parse('https://api.example.test/api/marks');

    final first = buildApiRequestDedupeKey('GET', uri, 'student-a');
    final second = buildApiRequestDedupeKey('GET', uri, 'student-b');

    expect(first, isNot(second));
  });

  test('cache keys isolate environment and account switches', () {
    final productionA = buildApiCacheKey(
      '/api/news',
      environment: 'production',
      sessionToken: 'student-a',
    );
    final productionB = buildApiCacheKey(
      '/api/news',
      environment: 'production',
      sessionToken: 'student-b',
    );
    final stagingA = buildApiCacheKey(
      '/api/news',
      environment: 'staging',
      sessionToken: 'student-a',
    );

    expect(productionA, isNot(productionB));
    expect(productionA, isNot(stagingA));
  });
}
