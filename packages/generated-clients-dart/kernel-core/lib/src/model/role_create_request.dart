//
// AUTO-GENERATED FILE, DO NOT MODIFY!
//

// ignore_for_file: unused_element
import 'package:built_collection/built_collection.dart';
import 'package:built_value/built_value.dart';
import 'package:built_value/serializer.dart';

part 'role_create_request.g.dart';

/// RoleCreateRequest
///
/// Properties:
/// * [unitId] 
/// * [labelDe] 
/// * [labelEn] 
/// * [capabilityKeys] 
@BuiltValue()
abstract class RoleCreateRequest implements Built<RoleCreateRequest, RoleCreateRequestBuilder> {
  @BuiltValueField(wireName: r'unitId')
  String? get unitId;

  @BuiltValueField(wireName: r'labelDe')
  String get labelDe;

  @BuiltValueField(wireName: r'labelEn')
  String get labelEn;

  @BuiltValueField(wireName: r'capabilityKeys')
  BuiltList<String> get capabilityKeys;

  RoleCreateRequest._();

  factory RoleCreateRequest([void updates(RoleCreateRequestBuilder b)]) = _$RoleCreateRequest;

  @BuiltValueHook(initializeBuilder: true)
  static void _defaults(RoleCreateRequestBuilder b) => b;

  @BuiltValueSerializer(custom: true)
  static Serializer<RoleCreateRequest> get serializer => _$RoleCreateRequestSerializer();
}

class _$RoleCreateRequestSerializer implements PrimitiveSerializer<RoleCreateRequest> {
  @override
  final Iterable<Type> types = const [RoleCreateRequest, _$RoleCreateRequest];

  @override
  final String wireName = r'RoleCreateRequest';

  Iterable<Object?> _serializeProperties(
    Serializers serializers,
    RoleCreateRequest object, {
    FullType specifiedType = FullType.unspecified,
  }) sync* {
    if (object.unitId != null) {
      yield r'unitId';
      yield serializers.serialize(
        object.unitId,
        specifiedType: const FullType(String),
      );
    }
    yield r'labelDe';
    yield serializers.serialize(
      object.labelDe,
      specifiedType: const FullType(String),
    );
    yield r'labelEn';
    yield serializers.serialize(
      object.labelEn,
      specifiedType: const FullType(String),
    );
    yield r'capabilityKeys';
    yield serializers.serialize(
      object.capabilityKeys,
      specifiedType: const FullType(BuiltList, [FullType(String)]),
    );
  }

  @override
  Object serialize(
    Serializers serializers,
    RoleCreateRequest object, {
    FullType specifiedType = FullType.unspecified,
  }) {
    return _serializeProperties(serializers, object, specifiedType: specifiedType).toList();
  }

  void _deserializeProperties(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
    required List<Object?> serializedList,
    required RoleCreateRequestBuilder result,
    required List<Object?> unhandled,
  }) {
    for (var i = 0; i < serializedList.length; i += 2) {
      final key = serializedList[i] as String;
      final value = serializedList[i + 1];
      switch (key) {
        case r'unitId':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.unitId = valueDes;
          break;
        case r'labelDe':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.labelDe = valueDes;
          break;
        case r'labelEn':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.labelEn = valueDes;
          break;
        case r'capabilityKeys':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(BuiltList, [FullType(String)]),
          ) as BuiltList<String>;
          result.capabilityKeys.replace(valueDes);
          break;
        default:
          unhandled.add(key);
          unhandled.add(value);
          break;
      }
    }
  }

  @override
  RoleCreateRequest deserialize(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
  }) {
    final result = RoleCreateRequestBuilder();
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

