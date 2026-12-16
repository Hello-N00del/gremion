//
// AUTO-GENERATED FILE, DO NOT MODIFY!
//

// ignore_for_file: unused_element
import 'package:built_collection/built_collection.dart';
import 'package:built_value/built_value.dart';
import 'package:built_value/serializer.dart';

part 'update_seat_request.g.dart';

/// UpdateSeatRequest
///
/// Properties:
/// * [title] 
/// * [graceDays] 
/// * [orgUnitId] 
/// * [conferredRoleKey] 
/// * [capabilityKeys] - The rights of the office's own bundle.
/// * [expectedVersion] 
@BuiltValue()
abstract class UpdateSeatRequest implements Built<UpdateSeatRequest, UpdateSeatRequestBuilder> {
  @BuiltValueField(wireName: r'title')
  String? get title;

  @BuiltValueField(wireName: r'graceDays')
  int? get graceDays;

  @BuiltValueField(wireName: r'orgUnitId')
  String? get orgUnitId;

  @BuiltValueField(wireName: r'conferredRoleKey')
  String? get conferredRoleKey;

  /// The rights of the office's own bundle.
  @BuiltValueField(wireName: r'capabilityKeys')
  BuiltList<String>? get capabilityKeys;

  @BuiltValueField(wireName: r'expectedVersion')
  int? get expectedVersion;

  UpdateSeatRequest._();

  factory UpdateSeatRequest([void updates(UpdateSeatRequestBuilder b)]) = _$UpdateSeatRequest;

  @BuiltValueHook(initializeBuilder: true)
  static void _defaults(UpdateSeatRequestBuilder b) => b;

  @BuiltValueSerializer(custom: true)
  static Serializer<UpdateSeatRequest> get serializer => _$UpdateSeatRequestSerializer();
}

class _$UpdateSeatRequestSerializer implements PrimitiveSerializer<UpdateSeatRequest> {
  @override
  final Iterable<Type> types = const [UpdateSeatRequest, _$UpdateSeatRequest];

  @override
  final String wireName = r'UpdateSeatRequest';

  Iterable<Object?> _serializeProperties(
    Serializers serializers,
    UpdateSeatRequest object, {
    FullType specifiedType = FullType.unspecified,
  }) sync* {
    if (object.title != null) {
      yield r'title';
      yield serializers.serialize(
        object.title,
        specifiedType: const FullType(String),
      );
    }
    if (object.graceDays != null) {
      yield r'graceDays';
      yield serializers.serialize(
        object.graceDays,
        specifiedType: const FullType(int),
      );
    }
    if (object.orgUnitId != null) {
      yield r'orgUnitId';
      yield serializers.serialize(
        object.orgUnitId,
        specifiedType: const FullType(String),
      );
    }
    if (object.conferredRoleKey != null) {
      yield r'conferredRoleKey';
      yield serializers.serialize(
        object.conferredRoleKey,
        specifiedType: const FullType.nullable(String),
      );
    }
    if (object.capabilityKeys != null) {
      yield r'capabilityKeys';
      yield serializers.serialize(
        object.capabilityKeys,
        specifiedType: const FullType(BuiltList, [FullType(String)]),
      );
    }
    if (object.expectedVersion != null) {
      yield r'expectedVersion';
      yield serializers.serialize(
        object.expectedVersion,
        specifiedType: const FullType(int),
      );
    }
  }

  @override
  Object serialize(
    Serializers serializers,
    UpdateSeatRequest object, {
    FullType specifiedType = FullType.unspecified,
  }) {
    return _serializeProperties(serializers, object, specifiedType: specifiedType).toList();
  }

  void _deserializeProperties(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
    required List<Object?> serializedList,
    required UpdateSeatRequestBuilder result,
    required List<Object?> unhandled,
  }) {
    for (var i = 0; i < serializedList.length; i += 2) {
      final key = serializedList[i] as String;
      final value = serializedList[i + 1];
      switch (key) {
        case r'title':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.title = valueDes;
          break;
        case r'graceDays':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(int),
          ) as int;
          result.graceDays = valueDes;
          break;
        case r'orgUnitId':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.orgUnitId = valueDes;
          break;
        case r'conferredRoleKey':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType.nullable(String),
          ) as String?;
          if (valueDes == null) continue;
          result.conferredRoleKey = valueDes;
          break;
        case r'capabilityKeys':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(BuiltList, [FullType(String)]),
          ) as BuiltList<String>;
          result.capabilityKeys.replace(valueDes);
          break;
        case r'expectedVersion':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(int),
          ) as int;
          result.expectedVersion = valueDes;
          break;
        default:
          unhandled.add(key);
          unhandled.add(value);
          break;
      }
    }
  }

  @override
  UpdateSeatRequest deserialize(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
  }) {
    final result = UpdateSeatRequestBuilder();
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

