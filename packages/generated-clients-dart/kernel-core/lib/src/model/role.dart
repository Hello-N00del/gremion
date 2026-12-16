//
// AUTO-GENERATED FILE, DO NOT MODIFY!
//

// ignore_for_file: unused_element
import 'package:built_collection/built_collection.dart';
import 'package:built_value/built_value.dart';
import 'package:built_value/serializer.dart';

part 'role.g.dart';

/// Role
///
/// Properties:
/// * [roleKey] 
/// * [labelDe] 
/// * [labelEn] 
/// * [scopeLevel] 
/// * [privileged] 
/// * [capabilityKeys] 
/// * [origin] 
/// * [state] 
/// * [ownerOrgUnitId] 
/// * [rowVersion] 
@BuiltValue()
abstract class Role implements Built<Role, RoleBuilder> {
  @BuiltValueField(wireName: r'roleKey')
  String get roleKey;

  @BuiltValueField(wireName: r'labelDe')
  String get labelDe;

  @BuiltValueField(wireName: r'labelEn')
  String get labelEn;

  @BuiltValueField(wireName: r'scopeLevel')
  RoleScopeLevelEnum get scopeLevel;
  // enum scopeLevelEnum {  body,  customer,  };

  @BuiltValueField(wireName: r'privileged')
  bool get privileged;

  @BuiltValueField(wireName: r'capabilityKeys')
  BuiltList<String> get capabilityKeys;

  @BuiltValueField(wireName: r'origin')
  RoleOriginEnum get origin;
  // enum originEnum {  vendor_default,  customer_defined,  };

  @BuiltValueField(wireName: r'state')
  RoleStateEnum get state;
  // enum stateEnum {  active,  retired,  };

  @BuiltValueField(wireName: r'ownerOrgUnitId')
  String? get ownerOrgUnitId;

  @BuiltValueField(wireName: r'rowVersion')
  int get rowVersion;

  Role._();

  factory Role([void updates(RoleBuilder b)]) = _$Role;

  @BuiltValueHook(initializeBuilder: true)
  static void _defaults(RoleBuilder b) => b;

  @BuiltValueSerializer(custom: true)
  static Serializer<Role> get serializer => _$RoleSerializer();
}

class _$RoleSerializer implements PrimitiveSerializer<Role> {
  @override
  final Iterable<Type> types = const [Role, _$Role];

  @override
  final String wireName = r'Role';

  Iterable<Object?> _serializeProperties(
    Serializers serializers,
    Role object, {
    FullType specifiedType = FullType.unspecified,
  }) sync* {
    yield r'roleKey';
    yield serializers.serialize(
      object.roleKey,
      specifiedType: const FullType(String),
    );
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
    yield r'scopeLevel';
    yield serializers.serialize(
      object.scopeLevel,
      specifiedType: const FullType(RoleScopeLevelEnum),
    );
    yield r'privileged';
    yield serializers.serialize(
      object.privileged,
      specifiedType: const FullType(bool),
    );
    yield r'capabilityKeys';
    yield serializers.serialize(
      object.capabilityKeys,
      specifiedType: const FullType(BuiltList, [FullType(String)]),
    );
    yield r'origin';
    yield serializers.serialize(
      object.origin,
      specifiedType: const FullType(RoleOriginEnum),
    );
    yield r'state';
    yield serializers.serialize(
      object.state,
      specifiedType: const FullType(RoleStateEnum),
    );
    yield r'ownerOrgUnitId';
    yield object.ownerOrgUnitId == null ? null : serializers.serialize(
      object.ownerOrgUnitId,
      specifiedType: const FullType.nullable(String),
    );
    yield r'rowVersion';
    yield serializers.serialize(
      object.rowVersion,
      specifiedType: const FullType(int),
    );
  }

  @override
  Object serialize(
    Serializers serializers,
    Role object, {
    FullType specifiedType = FullType.unspecified,
  }) {
    return _serializeProperties(serializers, object, specifiedType: specifiedType).toList();
  }

  void _deserializeProperties(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
    required List<Object?> serializedList,
    required RoleBuilder result,
    required List<Object?> unhandled,
  }) {
    for (var i = 0; i < serializedList.length; i += 2) {
      final key = serializedList[i] as String;
      final value = serializedList[i + 1];
      switch (key) {
        case r'roleKey':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.roleKey = valueDes;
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
        case r'scopeLevel':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(RoleScopeLevelEnum),
          ) as RoleScopeLevelEnum;
          result.scopeLevel = valueDes;
          break;
        case r'privileged':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(bool),
          ) as bool;
          result.privileged = valueDes;
          break;
        case r'capabilityKeys':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(BuiltList, [FullType(String)]),
          ) as BuiltList<String>;
          result.capabilityKeys.replace(valueDes);
          break;
        case r'origin':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(RoleOriginEnum),
          ) as RoleOriginEnum;
          result.origin = valueDes;
          break;
        case r'state':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(RoleStateEnum),
          ) as RoleStateEnum;
          result.state = valueDes;
          break;
        case r'ownerOrgUnitId':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType.nullable(String),
          ) as String?;
          if (valueDes == null) continue;
          result.ownerOrgUnitId = valueDes;
          break;
        case r'rowVersion':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(int),
          ) as int;
          result.rowVersion = valueDes;
          break;
        default:
          unhandled.add(key);
          unhandled.add(value);
          break;
      }
    }
  }

  @override
  Role deserialize(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
  }) {
    final result = RoleBuilder();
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

class RoleScopeLevelEnum extends EnumClass {

  @BuiltValueEnumConst(wireName: r'body')
  static const RoleScopeLevelEnum body = _$roleScopeLevelEnum_body;
  @BuiltValueEnumConst(wireName: r'customer')
  static const RoleScopeLevelEnum customer = _$roleScopeLevelEnum_customer;
  @BuiltValueEnumConst(wireName: r'unknown_default_open_api', fallback: true)
  static const RoleScopeLevelEnum unknownDefaultOpenApi = _$roleScopeLevelEnum_unknownDefaultOpenApi;

  static Serializer<RoleScopeLevelEnum> get serializer => _$roleScopeLevelEnumSerializer;

  const RoleScopeLevelEnum._(String name): super(name);

  static BuiltSet<RoleScopeLevelEnum> get values => _$roleScopeLevelEnumValues;
  static RoleScopeLevelEnum valueOf(String name) => _$roleScopeLevelEnumValueOf(name);
}

class RoleOriginEnum extends EnumClass {

  @BuiltValueEnumConst(wireName: r'vendor_default')
  static const RoleOriginEnum vendorDefault = _$roleOriginEnum_vendorDefault;
  @BuiltValueEnumConst(wireName: r'customer_defined')
  static const RoleOriginEnum customerDefined = _$roleOriginEnum_customerDefined;
  @BuiltValueEnumConst(wireName: r'unknown_default_open_api', fallback: true)
  static const RoleOriginEnum unknownDefaultOpenApi = _$roleOriginEnum_unknownDefaultOpenApi;

  static Serializer<RoleOriginEnum> get serializer => _$roleOriginEnumSerializer;

  const RoleOriginEnum._(String name): super(name);

  static BuiltSet<RoleOriginEnum> get values => _$roleOriginEnumValues;
  static RoleOriginEnum valueOf(String name) => _$roleOriginEnumValueOf(name);
}

class RoleStateEnum extends EnumClass {

  @BuiltValueEnumConst(wireName: r'active')
  static const RoleStateEnum active = _$roleStateEnum_active;
  @BuiltValueEnumConst(wireName: r'retired')
  static const RoleStateEnum retired = _$roleStateEnum_retired;
  @BuiltValueEnumConst(wireName: r'unknown_default_open_api', fallback: true)
  static const RoleStateEnum unknownDefaultOpenApi = _$roleStateEnum_unknownDefaultOpenApi;

  static Serializer<RoleStateEnum> get serializer => _$roleStateEnumSerializer;

  const RoleStateEnum._(String name): super(name);

  static BuiltSet<RoleStateEnum> get values => _$roleStateEnumValues;
  static RoleStateEnum valueOf(String name) => _$roleStateEnumValueOf(name);
}

