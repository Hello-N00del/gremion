//
// AUTO-GENERATED FILE, DO NOT MODIFY!
//

// ignore_for_file: unused_element
import 'package:built_collection/built_collection.dart';
import 'package:built_value/built_value.dart';
import 'package:built_value/serializer.dart';

part 'derived_grant.g.dart';

/// An open grant that follows the roster row it was derived from (a membership or a tenure). It ends with that row.
///
/// Properties:
/// * [grantId] 
/// * [bodyId] 
/// * [subjectPersonId] 
/// * [key] - The role the roster row confers.
/// * [source_] 
/// * [originKind] 
/// * [originId] - The membership or tenure the grant follows: end that to end the grant.
/// * [resourceKind] 
/// * [resourceId] 
/// * [validFrom] 
/// * [validUntil] 
/// * [state] 
@BuiltValue()
abstract class DerivedGrant implements Built<DerivedGrant, DerivedGrantBuilder> {
  @BuiltValueField(wireName: r'grantId')
  String get grantId;

  @BuiltValueField(wireName: r'bodyId')
  String get bodyId;

  @BuiltValueField(wireName: r'subjectPersonId')
  String get subjectPersonId;

  /// The role the roster row confers.
  @BuiltValueField(wireName: r'key')
  String get key;

  @BuiltValueField(wireName: r'source')
  DerivedGrantSource_Enum get source_;
  // enum source_Enum {  membership_default,  seat_tenure,  };

  @BuiltValueField(wireName: r'originKind')
  DerivedGrantOriginKindEnum get originKind;
  // enum originKindEnum {  membership,  tenure,  };

  /// The membership or tenure the grant follows: end that to end the grant.
  @BuiltValueField(wireName: r'originId')
  String get originId;

  @BuiltValueField(wireName: r'resourceKind')
  String? get resourceKind;

  @BuiltValueField(wireName: r'resourceId')
  String? get resourceId;

  @BuiltValueField(wireName: r'validFrom')
  String get validFrom;

  @BuiltValueField(wireName: r'validUntil')
  String? get validUntil;

  @BuiltValueField(wireName: r'state')
  DerivedGrantStateEnum get state;
  // enum stateEnum {  scheduled,  active,  };

  DerivedGrant._();

  factory DerivedGrant([void updates(DerivedGrantBuilder b)]) = _$DerivedGrant;

  @BuiltValueHook(initializeBuilder: true)
  static void _defaults(DerivedGrantBuilder b) => b;

  @BuiltValueSerializer(custom: true)
  static Serializer<DerivedGrant> get serializer => _$DerivedGrantSerializer();
}

class _$DerivedGrantSerializer implements PrimitiveSerializer<DerivedGrant> {
  @override
  final Iterable<Type> types = const [DerivedGrant, _$DerivedGrant];

  @override
  final String wireName = r'DerivedGrant';

  Iterable<Object?> _serializeProperties(
    Serializers serializers,
    DerivedGrant object, {
    FullType specifiedType = FullType.unspecified,
  }) sync* {
    yield r'grantId';
    yield serializers.serialize(
      object.grantId,
      specifiedType: const FullType(String),
    );
    yield r'bodyId';
    yield serializers.serialize(
      object.bodyId,
      specifiedType: const FullType(String),
    );
    yield r'subjectPersonId';
    yield serializers.serialize(
      object.subjectPersonId,
      specifiedType: const FullType(String),
    );
    yield r'key';
    yield serializers.serialize(
      object.key,
      specifiedType: const FullType(String),
    );
    yield r'source';
    yield serializers.serialize(
      object.source_,
      specifiedType: const FullType(DerivedGrantSource_Enum),
    );
    yield r'originKind';
    yield serializers.serialize(
      object.originKind,
      specifiedType: const FullType(DerivedGrantOriginKindEnum),
    );
    yield r'originId';
    yield serializers.serialize(
      object.originId,
      specifiedType: const FullType(String),
    );
    if (object.resourceKind != null) {
      yield r'resourceKind';
      yield serializers.serialize(
        object.resourceKind,
        specifiedType: const FullType.nullable(String),
      );
    }
    if (object.resourceId != null) {
      yield r'resourceId';
      yield serializers.serialize(
        object.resourceId,
        specifiedType: const FullType.nullable(String),
      );
    }
    yield r'validFrom';
    yield serializers.serialize(
      object.validFrom,
      specifiedType: const FullType(String),
    );
    if (object.validUntil != null) {
      yield r'validUntil';
      yield serializers.serialize(
        object.validUntil,
        specifiedType: const FullType.nullable(String),
      );
    }
    yield r'state';
    yield serializers.serialize(
      object.state,
      specifiedType: const FullType(DerivedGrantStateEnum),
    );
  }

  @override
  Object serialize(
    Serializers serializers,
    DerivedGrant object, {
    FullType specifiedType = FullType.unspecified,
  }) {
    return _serializeProperties(serializers, object, specifiedType: specifiedType).toList();
  }

  void _deserializeProperties(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
    required List<Object?> serializedList,
    required DerivedGrantBuilder result,
    required List<Object?> unhandled,
  }) {
    for (var i = 0; i < serializedList.length; i += 2) {
      final key = serializedList[i] as String;
      final value = serializedList[i + 1];
      switch (key) {
        case r'grantId':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.grantId = valueDes;
          break;
        case r'bodyId':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.bodyId = valueDes;
          break;
        case r'subjectPersonId':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.subjectPersonId = valueDes;
          break;
        case r'key':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.key = valueDes;
          break;
        case r'source':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(DerivedGrantSource_Enum),
          ) as DerivedGrantSource_Enum;
          result.source_ = valueDes;
          break;
        case r'originKind':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(DerivedGrantOriginKindEnum),
          ) as DerivedGrantOriginKindEnum;
          result.originKind = valueDes;
          break;
        case r'originId':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.originId = valueDes;
          break;
        case r'resourceKind':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType.nullable(String),
          ) as String?;
          if (valueDes == null) continue;
          result.resourceKind = valueDes;
          break;
        case r'resourceId':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType.nullable(String),
          ) as String?;
          if (valueDes == null) continue;
          result.resourceId = valueDes;
          break;
        case r'validFrom':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.validFrom = valueDes;
          break;
        case r'validUntil':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType.nullable(String),
          ) as String?;
          if (valueDes == null) continue;
          result.validUntil = valueDes;
          break;
        case r'state':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(DerivedGrantStateEnum),
          ) as DerivedGrantStateEnum;
          result.state = valueDes;
          break;
        default:
          unhandled.add(key);
          unhandled.add(value);
          break;
      }
    }
  }

  @override
  DerivedGrant deserialize(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
  }) {
    final result = DerivedGrantBuilder();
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

class DerivedGrantSource_Enum extends EnumClass {

  @BuiltValueEnumConst(wireName: r'membership_default')
  static const DerivedGrantSource_Enum membershipDefault = _$derivedGrantSourceEnum_membershipDefault;
  @BuiltValueEnumConst(wireName: r'seat_tenure')
  static const DerivedGrantSource_Enum seatTenure = _$derivedGrantSourceEnum_seatTenure;
  @BuiltValueEnumConst(wireName: r'unknown_default_open_api', fallback: true)
  static const DerivedGrantSource_Enum unknownDefaultOpenApi = _$derivedGrantSourceEnum_unknownDefaultOpenApi;

  static Serializer<DerivedGrantSource_Enum> get serializer => _$derivedGrantSourceEnumSerializer;

  const DerivedGrantSource_Enum._(String name): super(name);

  static BuiltSet<DerivedGrantSource_Enum> get values => _$derivedGrantSourceEnumValues;
  static DerivedGrantSource_Enum valueOf(String name) => _$derivedGrantSourceEnumValueOf(name);
}

class DerivedGrantOriginKindEnum extends EnumClass {

  @BuiltValueEnumConst(wireName: r'membership')
  static const DerivedGrantOriginKindEnum membership = _$derivedGrantOriginKindEnum_membership;
  @BuiltValueEnumConst(wireName: r'tenure')
  static const DerivedGrantOriginKindEnum tenure = _$derivedGrantOriginKindEnum_tenure;
  @BuiltValueEnumConst(wireName: r'unknown_default_open_api', fallback: true)
  static const DerivedGrantOriginKindEnum unknownDefaultOpenApi = _$derivedGrantOriginKindEnum_unknownDefaultOpenApi;

  static Serializer<DerivedGrantOriginKindEnum> get serializer => _$derivedGrantOriginKindEnumSerializer;

  const DerivedGrantOriginKindEnum._(String name): super(name);

  static BuiltSet<DerivedGrantOriginKindEnum> get values => _$derivedGrantOriginKindEnumValues;
  static DerivedGrantOriginKindEnum valueOf(String name) => _$derivedGrantOriginKindEnumValueOf(name);
}

class DerivedGrantStateEnum extends EnumClass {

  @BuiltValueEnumConst(wireName: r'scheduled')
  static const DerivedGrantStateEnum scheduled = _$derivedGrantStateEnum_scheduled;
  @BuiltValueEnumConst(wireName: r'active')
  static const DerivedGrantStateEnum active = _$derivedGrantStateEnum_active;
  @BuiltValueEnumConst(wireName: r'unknown_default_open_api', fallback: true)
  static const DerivedGrantStateEnum unknownDefaultOpenApi = _$derivedGrantStateEnum_unknownDefaultOpenApi;

  static Serializer<DerivedGrantStateEnum> get serializer => _$derivedGrantStateEnumSerializer;

  const DerivedGrantStateEnum._(String name): super(name);

  static BuiltSet<DerivedGrantStateEnum> get values => _$derivedGrantStateEnumValues;
  static DerivedGrantStateEnum valueOf(String name) => _$derivedGrantStateEnumValueOf(name);
}

