//
// AUTO-GENERATED FILE, DO NOT MODIFY!
//

// ignore_for_file: unused_element
import 'package:built_collection/built_collection.dart';
import 'package:built_value/built_value.dart';
import 'package:built_value/serializer.dart';

part 'update_org_unit_request.g.dart';

/// UpdateOrgUnitRequest
///
/// Properties:
/// * [name] 
/// * [parentOrgUnitId] 
/// * [state] - archived ends every live membership and tenure of the committee now, retires its seats and archives it, in one transaction.
/// * [memberRoleKey] - What an ordinary member of a GROUP may do (null: the member bundle; a built-in member bundle or a role of the group's own). Needs idt.role.manage in the group; never a way to raise one's own rights.
/// * [expectedVersion] 
@BuiltValue()
abstract class UpdateOrgUnitRequest implements Built<UpdateOrgUnitRequest, UpdateOrgUnitRequestBuilder> {
  @BuiltValueField(wireName: r'name')
  String? get name;

  @BuiltValueField(wireName: r'parentOrgUnitId')
  String? get parentOrgUnitId;

  /// archived ends every live membership and tenure of the committee now, retires its seats and archives it, in one transaction.
  @BuiltValueField(wireName: r'state')
  UpdateOrgUnitRequestStateEnum? get state;
  // enum stateEnum {  archived,  };

  /// What an ordinary member of a GROUP may do (null: the member bundle; a built-in member bundle or a role of the group's own). Needs idt.role.manage in the group; never a way to raise one's own rights.
  @BuiltValueField(wireName: r'memberRoleKey')
  String? get memberRoleKey;

  @BuiltValueField(wireName: r'expectedVersion')
  int? get expectedVersion;

  UpdateOrgUnitRequest._();

  factory UpdateOrgUnitRequest([void updates(UpdateOrgUnitRequestBuilder b)]) = _$UpdateOrgUnitRequest;

  @BuiltValueHook(initializeBuilder: true)
  static void _defaults(UpdateOrgUnitRequestBuilder b) => b;

  @BuiltValueSerializer(custom: true)
  static Serializer<UpdateOrgUnitRequest> get serializer => _$UpdateOrgUnitRequestSerializer();
}

class _$UpdateOrgUnitRequestSerializer implements PrimitiveSerializer<UpdateOrgUnitRequest> {
  @override
  final Iterable<Type> types = const [UpdateOrgUnitRequest, _$UpdateOrgUnitRequest];

  @override
  final String wireName = r'UpdateOrgUnitRequest';

  Iterable<Object?> _serializeProperties(
    Serializers serializers,
    UpdateOrgUnitRequest object, {
    FullType specifiedType = FullType.unspecified,
  }) sync* {
    if (object.name != null) {
      yield r'name';
      yield serializers.serialize(
        object.name,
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
    if (object.state != null) {
      yield r'state';
      yield serializers.serialize(
        object.state,
        specifiedType: const FullType(UpdateOrgUnitRequestStateEnum),
      );
    }
    if (object.memberRoleKey != null) {
      yield r'memberRoleKey';
      yield serializers.serialize(
        object.memberRoleKey,
        specifiedType: const FullType.nullable(String),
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
    UpdateOrgUnitRequest object, {
    FullType specifiedType = FullType.unspecified,
  }) {
    return _serializeProperties(serializers, object, specifiedType: specifiedType).toList();
  }

  void _deserializeProperties(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
    required List<Object?> serializedList,
    required UpdateOrgUnitRequestBuilder result,
    required List<Object?> unhandled,
  }) {
    for (var i = 0; i < serializedList.length; i += 2) {
      final key = serializedList[i] as String;
      final value = serializedList[i + 1];
      switch (key) {
        case r'name':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.name = valueDes;
          break;
        case r'parentOrgUnitId':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType.nullable(String),
          ) as String?;
          if (valueDes == null) continue;
          result.parentOrgUnitId = valueDes;
          break;
        case r'state':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(UpdateOrgUnitRequestStateEnum),
          ) as UpdateOrgUnitRequestStateEnum;
          result.state = valueDes;
          break;
        case r'memberRoleKey':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType.nullable(String),
          ) as String?;
          if (valueDes == null) continue;
          result.memberRoleKey = valueDes;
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
  UpdateOrgUnitRequest deserialize(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
  }) {
    final result = UpdateOrgUnitRequestBuilder();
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

class UpdateOrgUnitRequestStateEnum extends EnumClass {

  /// archived ends every live membership and tenure of the committee now, retires its seats and archives it, in one transaction.
  @BuiltValueEnumConst(wireName: r'archived')
  static const UpdateOrgUnitRequestStateEnum archived = _$updateOrgUnitRequestStateEnum_archived;
  /// archived ends every live membership and tenure of the committee now, retires its seats and archives it, in one transaction.
  @BuiltValueEnumConst(wireName: r'unknown_default_open_api', fallback: true)
  static const UpdateOrgUnitRequestStateEnum unknownDefaultOpenApi = _$updateOrgUnitRequestStateEnum_unknownDefaultOpenApi;

  static Serializer<UpdateOrgUnitRequestStateEnum> get serializer => _$updateOrgUnitRequestStateEnumSerializer;

  const UpdateOrgUnitRequestStateEnum._(String name): super(name);

  static BuiltSet<UpdateOrgUnitRequestStateEnum> get values => _$updateOrgUnitRequestStateEnumValues;
  static UpdateOrgUnitRequestStateEnum valueOf(String name) => _$updateOrgUnitRequestStateEnumValueOf(name);
}

