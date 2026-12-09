import 'api_client.dart';

abstract interface class CommunityFeedSource {
  Future<JsonMap> posts({int cursor = 0});

  Future<JsonMap> mine();

  Future<JsonMap> react(String id);

  Future<JsonMap> bookmark(String id);
}

final class EliteApiCommunityFeedSource implements CommunityFeedSource {
  const EliteApiCommunityFeedSource();

  @override
  Future<JsonMap> posts({int cursor = 0}) =>
      EliteApi.instance.communityPosts(cursor: cursor);

  @override
  Future<JsonMap> mine() => EliteApi.instance.myCommunityPosts();

  @override
  Future<JsonMap> react(String id) => EliteApi.instance.reactToPost(id);

  @override
  Future<JsonMap> bookmark(String id) => EliteApi.instance.bookmarkPost(id);
}
