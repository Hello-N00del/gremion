//
// AUTO-GENERATED FILE, DO NOT MODIFY!
//

// ignore_for_file: unused_element
import 'package:built_collection/built_collection.dart';
import 'package:built_value/built_value.dart';
import 'package:built_value/serializer.dart';

part 'ensured_person.g.dart';

/// EnsuredPerson
///
/// Properties:
/// * [personId] 
/// * [accountState] 
/// * [created] 
/// * [rowVersion] 
@BuiltValue()
abstract class EnsuredPerson implements Built<EnsuredPerson, EnsuredPersonBuilder> {
  @BuiltValueField(wireName: r'personId')
  String get personId;

  @BuiltValueField(wireName: r'accountState')
  EnsuredPersonAccountStateEnum get accountState;
  // enum accountStateEnum {  invited,  active,  disabled,  };

  @BuiltValueField(wireName: r'created')
  bool get created;

  @BuiltValueField(wireName: r'rowVersion')
  int get rowVersion;

  EnsuredPerson._();

  factory EnsuredPerson([void updates(EnsuredPersonBuilder b)]) = _$EnsuredPerson;

  @BuiltValueHook(initializeBuilder: true)
  static void _defaults(EnsuredPersonBuilder b) => b;

  @BuiltValueSerializer(custom: true)
  static Serializer<EnsuredPerson> get serializer => _$EnsuredPersonSerializer();
}

class _$EnsuredPersonSerializer implements PrimitiveSerializer<EnsuredPerson> {
  @override
  final Iterable<Type> types = const [EnsuredPerson, _$EnsuredPerson];

  @override
  final String wireName = r'EnsuredPerson';

  Iterable<Object?> _serializeProperties(
    Serializers serializers,
    EnsuredPerson object, {
    FullType specifiedType = FullType.unspecified,
  }) sync* {
    yield r'personId';
    yield serializers.serialize(
      object.personId,
      specifiedType: const FullType(String),
    );
    yield r'accountState';
    yield serializers.serialize(
      object.accountState,
      specifiedType: const FullType(EnsuredPersonAccountStateEnum),
    );
    yield r'created';
    yield serializers.serialize(
      object.created,
      specifiedType: const FullType(bool),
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
    EnsuredPerson object, {
    FullType specifiedType = FullType.unspecified,
  }) {
    return _serializeProperties(serializers, object, specifiedType: specifiedType).toList();
  }

  void _deserializeProperties(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
    required List<Object?> serializedList,
    required EnsuredPersonBuilder result,
    required List<Object?> unhandled,
  }) {
    for (var i = 0; i < serializedList.length; i += 2) {
      final key = serializedList[i] as String;
      final value = serializedList[i + 1];
      switch (key) {
        case r'personId':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.personId = valueDes;
          break;
        case r'accountState':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(EnsuredPersonAccountStateEnum),
          ) as EnsuredPersonAccountStateEnum;
          result.accountState = valueDes;
          break;
        case r'created':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(bool),
          ) as bool;
          result.created = valueDes;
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
  EnsuredPerson deserialize(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
  }) {
    final result = EnsuredPersonBuilder();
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

class EnsuredPersonAccountStateEnum extends EnumClass {

  @BuiltValueEnumConst(wireName: r'invited')
  static const EnsuredPersonAccountStateEnum invited = _$ensuredPersonAccountStateEnum_invited;
  @BuiltValueEnumConst(wireName: r'active')
  static const EnsuredPersonAccountStateEnum active = _$ensuredPersonAccountStateEnum_active;
  @BuiltValueEnumConst(wireName: r'disabled')
  static const EnsuredPersonAccountStateEnum disabled = _$ensuredPersonAccountStateEnum_disabled;
  @BuiltValueEnumConst(wireName: r'unknown_default_open_api', fallback: true)
  static const EnsuredPersonAccountStateEnum unknownDefaultOpenApi = _$ensuredPersonAccountStateEnum_unknownDefaultOpenApi;

  static Serializer<EnsuredPersonAccountStateEnum> get serializer => _$ensuredPersonAccountStateEnumSerializer;

  const EnsuredPersonAccountStateEnum._(String name): super(name);

  static BuiltSet<EnsuredPersonAccountStateEnum> get values => _$ensuredPersonAccountStateEnumValues;
  static EnsuredPersonAccountStateEnum valueOf(String name) => _$ensuredPersonAccountStateEnumValueOf(name);
}

