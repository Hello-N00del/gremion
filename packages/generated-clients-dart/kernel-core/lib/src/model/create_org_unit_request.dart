//
// AUTO-GENERATED FILE, DO NOT MODIFY!
//

// ignore_for_file: unused_element
import 'package:built_value/built_value.dart';
import 'package:built_value/serializer.dart';

part 'create_org_unit_request.g.dart';

/// CreateOrgUnitRequest
///
/// Properties:
/// * [kindKey] 
/// * [name] 
/// * [appUnitId] - The id the committee has in the app (org_units.id).
/// * [orgUnitId] - The v7 id the committee is minted with (a new committee: org_units.id equals it).
/// * [parentOrgUnitId] 
@BuiltValue()
abstract class CreateOrgUnitRequest implements Built<CreateOrgUnitRequest, CreateOrgUnitRequestBuilder> {
  @BuiltValueField(wireName: r'kindKey')
  String get kindKey;

  @BuiltValueField(wireName: r'name')
  String get name;

  /// The id the committee has in the app (org_units.id).
  @BuiltValueField(wireName: r'appUnitId')
  String get appUnitId;

  /// The v7 id the committee is minted with (a new committee: org_units.id equals it).
  @BuiltValueField(wireName: r'orgUnitId')
  String? get orgUnitId;

  @BuiltValueField(wireName: r'parentOrgUnitId')
  String? get parentOrgUnitId;

  CreateOrgUnitRequest._();

  factory CreateOrgUnitRequest([void updates(CreateOrgUnitRequestBuilder b)]) = _$CreateOrgUnitRequest;

  @BuiltValueHook(initializeBuilder: true)
  static void _defaults(CreateOrgUnitRequestBuilder b) => b;

  @BuiltValueSerializer(custom: true)
  static Serializer<CreateOrgUnitRequest> get serializer => _$CreateOrgUnitRequestSerializer();
}

class _$CreateOrgUnitRequestSerializer implements PrimitiveSerializer<CreateOrgUnitRequest> {
  @override
  final Iterable<Type> types = const [CreateOrgUnitRequest, _$CreateOrgUnitRequest];

  @override
  final String wireName = r'CreateOrgUnitRequest';

  Iterable<Object?> _serializeProperties(
    Serializers serializers,
    CreateOrgUnitRequest object, {
    FullType specifiedType = FullType.unspecified,
  }) sync* {
    yield r'kindKey';
    yield serializers.serialize(
      object.kindKey,
      specifiedType: const FullType(String),
    );
    yield r'name';
    yield serializers.serialize(
      object.name,
      specifiedType: const FullType(String),
    );
    yield r'appUnitId';
    yield serializers.serialize(
      object.appUnitId,
      specifiedType: const FullType(String),
    );
    if (object.orgUnitId != null) {
      yield r'orgUnitId';
      yield serializers.serialize(
        object.orgUnitId,
        specifiedType: const FullType(String),
      );
    }
    if (object.parentOrgUnitId != null) {
      yield r'parentOrgUnitId';
      yield serializers.serialize(
        object.parentOrgUnitId,
        specifiedType: const FullType.nullable(String),
      );
    }
  }

  @override
  Object serialize(
    Serializers serializers,
    CreateOrgUnitRequest object, {
    FullType specifiedType = FullType.unspecified,
  }) {
    return _serializeProperties(serializers, object, specifiedType: specifiedType).toList();
  }

  void _deserializeProperties(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
    required List<Object?> serializedList,
    required CreateOrgUnitRequestBuilder result,
    required List<Object?> unhandled,
  }) {
    for (var i = 0; i < serializedList.length; i += 2) {
      final key = serializedList[i] as String;
      final value = serializedList[i + 1];
      switch (key) {
        case r'kindKey':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.kindKey = valueDes;
          break;
        case r'name':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.name = valueDes;
          break;
        case r'appUnitId':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.appUnitId = valueDes;
          break;
        case r'orgUnitId':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.orgUnitId = valueDes;
          break;
        case r'parentOrgUnitId':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType.nullable(String),
          ) as String?;
          if (valueDes == null) continue;
          result.parentOrgUnitId = valueDes;
          break;
        default:
          unhandled.add(key);
          unhandled.add(value);
          break;
      }
    }
  }

  @override
  CreateOrgUnitRequest deserialize(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
  }) {
    final result = CreateOrgUnitRequestBuilder();
    final serializedList = (serialized as Iterable<Object?>).toList();
    final unhandled = <Object?>[];
    _deserializeProperties(
      serializers,
      serialized,
      specifiedType: specifiedType,
      serializedList: serializedList,
      unhandled: unhandled,
      result: result,
    );
    return result.build();
  }
}

