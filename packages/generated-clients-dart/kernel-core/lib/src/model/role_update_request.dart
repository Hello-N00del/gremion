//
// AUTO-GENERATED FILE, DO NOT MODIFY!
//

// ignore_for_file: unused_element
import 'package:built_collection/built_collection.dart';
import 'package:built_value/built_value.dart';
import 'package:built_value/serializer.dart';

part 'role_update_request.g.dart';

/// RoleUpdateRequest
///
/// Properties:
/// * [labelDe] 
/// * [labelEn] 
/// * [capabilityKeys] 
@BuiltValue()
abstract class RoleUpdateRequest implements Built<RoleUpdateRequest, RoleUpdateRequestBuilder> {
  @BuiltValueField(wireName: r'labelDe')
  String? get labelDe;

  @BuiltValueField(wireName: r'labelEn')
  String? get labelEn;

  @BuiltValueField(wireName: r'capabilityKeys')
  BuiltList<String>? get capabilityKeys;

  RoleUpdateRequest._();

  factory RoleUpdateRequest([void updates(RoleUpdateRequestBuilder b)]) = _$RoleUpdateRequest;

  @BuiltValueHook(initializeBuilder: true)
  static void _defaults(RoleUpdateRequestBuilder b) => b;

  @BuiltValueSerializer(custom: true)
  static Serializer<RoleUpdateRequest> get serializer => _$RoleUpdateRequestSerializer();
}

class _$RoleUpdateRequestSerializer implements PrimitiveSerializer<RoleUpdateRequest> {
  @override
  final Iterable<Type> types = const [RoleUpdateRequest, _$RoleUpdateRequest];

  @override
  final String wireName = r'RoleUpdateRequest';

  Iterable<Object?> _serializeProperties(
    Serializers serializers,
    RoleUpdateRequest object, {
    FullType specifiedType = FullType.unspecified,
  }) sync* {
    if (object.labelDe != null) {
      yield r'labelDe';
      yield serializers.serialize(
        object.labelDe,
        specifiedType: const FullType(String),
      );
    }
    if (object.labelEn != null) {
      yield r'labelEn';
      yield serializers.serialize(
        object.labelEn,
        specifiedType: const FullType(String),
      );
    }
    if (object.capabilityKeys != null) {
      yield r'capabilityKeys';
      yield serializers.serialize(
        object.capabilityKeys,
        specifiedType: const FullType(BuiltList, [FullType(String)]),
      );
    }
  }

  @override
  Object serialize(
    Serializers serializers,
    RoleUpdateRequest object, {
    FullType specifiedType = FullType.unspecified,
  }) {
    return _serializeProperties(serializers, object, specifiedType: specifiedType).toList();
  }

  void _deserializeProperties(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
    required List<Object?> serializedList,
    required RoleUpdateRequestBuilder result,
    required List<Object?> unhandled,
  }) {
    for (var i = 0; i < serializedList.length; i += 2) {
      final key = serializedList[i] as String;
      final value = serializedList[i + 1];
      switch (key) {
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
  RoleUpdateRequest deserialize(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
  }) {
    final result = RoleUpdateRequestBuilder();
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

