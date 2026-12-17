//
// AUTO-GENERATED FILE, DO NOT MODIFY!
//

// ignore_for_file: unused_element
import 'package:built_collection/built_collection.dart';
import 'package:built_value/built_value.dart';
import 'package:built_value/serializer.dart';

part 'basis.g.dart';

/// What a voting or office change is based on: an election result, a decision, a paper decision.
///
/// Properties:
/// * [kind] 
/// * [ref] 
/// * [note] 
@BuiltValue()
abstract class Basis implements Built<Basis, BasisBuilder> {
  @BuiltValueField(wireName: r'kind')
  BasisKindEnum get kind;
  // enum kindEnum {  election,  decision,  paper,  };

  @BuiltValueField(wireName: r'ref')
  String? get ref;

  @BuiltValueField(wireName: r'note')
  String? get note;

  Basis._();

  factory Basis([void updates(BasisBuilder b)]) = _$Basis;

  @BuiltValueHook(initializeBuilder: true)
  static void _defaults(BasisBuilder b) => b;

  @BuiltValueSerializer(custom: true)
  static Serializer<Basis> get serializer => _$BasisSerializer();
}

class _$BasisSerializer implements PrimitiveSerializer<Basis> {
  @override
  final Iterable<Type> types = const [Basis, _$Basis];

  @override
  final String wireName = r'Basis';

  Iterable<Object?> _serializeProperties(
    Serializers serializers,
    Basis object, {
    FullType specifiedType = FullType.unspecified,
  }) sync* {
    yield r'kind';
    yield serializers.serialize(
      object.kind,
      specifiedType: const FullType(BasisKindEnum),
    );
    if (object.ref != null) {
      yield r'ref';
      yield serializers.serialize(
        object.ref,
        specifiedType: const FullType(String),
      );
    }
    if (object.note != null) {
      yield r'note';
      yield serializers.serialize(
        object.note,
        specifiedType: const FullType(String),
      );
    }
  }

  @override
  Object serialize(
    Serializers serializers,
    Basis object, {
    FullType specifiedType = FullType.unspecified,
  }) {
    return _serializeProperties(serializers, object, specifiedType: specifiedType).toList();
  }

  void _deserializeProperties(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
    required List<Object?> serializedList,
    required BasisBuilder result,
    required List<Object?> unhandled,
  }) {
    for (var i = 0; i < serializedList.length; i += 2) {
      final key = serializedList[i] as String;
      final value = serializedList[i + 1];
      switch (key) {
        case r'kind':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(BasisKindEnum),
          ) as BasisKindEnum;
          result.kind = valueDes;
          break;
        case r'ref':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.ref = valueDes;
          break;
        case r'note':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.note = valueDes;
          break;
        default:
          unhandled.add(key);
          unhandled.add(value);
          break;
      }
    }
  }

  @override
  Basis deserialize(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
  }) {
    final result = BasisBuilder();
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

class BasisKindEnum extends EnumClass {

  @BuiltValueEnumConst(wireName: r'election')
  static const BasisKindEnum election = _$basisKindEnum_election;
  @BuiltValueEnumConst(wireName: r'decision')
  static const BasisKindEnum decision = _$basisKindEnum_decision;
  @BuiltValueEnumConst(wireName: r'paper')
  static const BasisKindEnum paper = _$basisKindEnum_paper;
  @BuiltValueEnumConst(wireName: r'unknown_default_open_api', fallback: true)
  static const BasisKindEnum unknownDefaultOpenApi = _$basisKindEnum_unknownDefaultOpenApi;

  static Serializer<BasisKindEnum> get serializer => _$basisKindEnumSerializer;

  const BasisKindEnum._(String name): super(name);

  static BuiltSet<BasisKindEnum> get values => _$basisKindEnumValues;
  static BasisKindEnum valueOf(String name) => _$basisKindEnumValueOf(name);
}

