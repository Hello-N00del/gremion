//
// AUTO-GENERATED FILE, DO NOT MODIFY!
//

// ignore_for_file: unused_element
import 'package:gremion_kernel_core_client/src/model/basis.dart';
import 'package:built_collection/built_collection.dart';
import 'package:gremion_kernel_core_client/src/model/date.dart';
import 'package:built_value/built_value.dart';
import 'package:built_value/serializer.dart';

part 'start_tenure_request.g.dart';

/// StartTenureRequest
///
/// Properties:
/// * [personId] 
/// * [startsOn] 
/// * [plannedEndOn] 
/// * [wahlperiodeId] 
/// * [source_] 
/// * [mandateBeschlussRef] 
/// * [succession] - Default true: a single-holder seat with an open holder hands over, the old tenure ends the day before.
/// * [basis] 
@BuiltValue()
abstract class StartTenureRequest implements Built<StartTenureRequest, StartTenureRequestBuilder> {
  @BuiltValueField(wireName: r'personId')
  String get personId;

  @BuiltValueField(wireName: r'startsOn')
  Date get startsOn;

  @BuiltValueField(wireName: r'plannedEndOn')
  Date? get plannedEndOn;

  @BuiltValueField(wireName: r'wahlperiodeId')
  String? get wahlperiodeId;

  @BuiltValueField(wireName: r'source')
  StartTenureRequestSource_Enum get source_;
  // enum source_Enum {  election,  delegation,  appointment,  };

  @BuiltValueField(wireName: r'mandateBeschlussRef')
  String? get mandateBeschlussRef;

  /// Default true: a single-holder seat with an open holder hands over, the old tenure ends the day before.
  @BuiltValueField(wireName: r'succession')
  bool? get succession;

  @BuiltValueField(wireName: r'basis')
  Basis? get basis;

  StartTenureRequest._();

  factory StartTenureRequest([void updates(StartTenureRequestBuilder b)]) = _$StartTenureRequest;

  @BuiltValueHook(initializeBuilder: true)
  static void _defaults(StartTenureRequestBuilder b) => b;

  @BuiltValueSerializer(custom: true)
  static Serializer<StartTenureRequest> get serializer => _$StartTenureRequestSerializer();
}

class _$StartTenureRequestSerializer implements PrimitiveSerializer<StartTenureRequest> {
  @override
  final Iterable<Type> types = const [StartTenureRequest, _$StartTenureRequest];

  @override
  final String wireName = r'StartTenureRequest';

  Iterable<Object?> _serializeProperties(
    Serializers serializers,
    StartTenureRequest object, {
    FullType specifiedType = FullType.unspecified,
  }) sync* {
    yield r'personId';
    yield serializers.serialize(
      object.personId,
      specifiedType: const FullType(String),
    );
    yield r'startsOn';
    yield serializers.serialize(
      object.startsOn,
      specifiedType: const FullType(Date),
    );
    if (object.plannedEndOn != null) {
      yield r'plannedEndOn';
      yield serializers.serialize(
        object.plannedEndOn,
        specifiedType: const FullType.nullable(Date),
      );
    }
    if (object.wahlperiodeId != null) {
      yield r'wahlperiodeId';
      yield serializers.serialize(
        object.wahlperiodeId,
        specifiedType: const FullType.nullable(String),
      );
    }
    yield r'source';
    yield serializers.serialize(
      object.source_,
      specifiedType: const FullType(StartTenureRequestSource_Enum),
    );
    if (object.mandateBeschlussRef != null) {
      yield r'mandateBeschlussRef';
      yield serializers.serialize(
        object.mandateBeschlussRef,
        specifiedType: const FullType.nullable(String),
      );
    }
    if (object.succession != null) {
      yield r'succession';
      yield serializers.serialize(
        object.succession,
        specifiedType: const FullType(bool),
      );
    }
    if (object.basis != null) {
      yield r'basis';
      yield serializers.serialize(
        object.basis,
        specifiedType: const FullType(Basis),
      );
    }
  }

  @override
  Object serialize(
    Serializers serializers,
    StartTenureRequest object, {
    FullType specifiedType = FullType.unspecified,
  }) {
    return _serializeProperties(serializers, object, specifiedType: specifiedType).toList();
  }

  void _deserializeProperties(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
    required List<Object?> serializedList,
    required StartTenureRequestBuilder result,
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
        case r'startsOn':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(Date),
          ) as Date;
          result.startsOn = valueDes;
          break;
        case r'plannedEndOn':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType.nullable(Date),
          ) as Date?;
          if (valueDes == null) continue;
          result.plannedEndOn = valueDes;
          break;
        case r'wahlperiodeId':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType.nullable(String),
          ) as String?;
          if (valueDes == null) continue;
          result.wahlperiodeId = valueDes;
          break;
        case r'source':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(StartTenureRequestSource_Enum),
          ) as StartTenureRequestSource_Enum;
          result.source_ = valueDes;
          break;
        case r'mandateBeschlussRef':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType.nullable(String),
          ) as String?;
          if (valueDes == null) continue;
          result.mandateBeschlussRef = valueDes;
          break;
        case r'succession':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(bool),
          ) as bool;
          result.succession = valueDes;
          break;
        case r'basis':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(Basis),
          ) as Basis;
          result.basis.replace(valueDes);
          break;
        default:
          unhandled.add(key);
          unhandled.add(value);
          break;
      }
    }
  }

  @override
  StartTenureRequest deserialize(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
  }) {
    final result = StartTenureRequestBuilder();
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

class StartTenureRequestSource_Enum extends EnumClass {

  @BuiltValueEnumConst(wireName: r'election')
  static const StartTenureRequestSource_Enum election = _$startTenureRequestSourceEnum_election;
  @BuiltValueEnumConst(wireName: r'delegation')
  static const StartTenureRequestSource_Enum delegation = _$startTenureRequestSourceEnum_delegation;
  @BuiltValueEnumConst(wireName: r'appointment')
  static const StartTenureRequestSource_Enum appointment = _$startTenureRequestSourceEnum_appointment;
  @BuiltValueEnumConst(wireName: r'unknown_default_open_api', fallback: true)
  static const StartTenureRequestSource_Enum unknownDefaultOpenApi = _$startTenureRequestSourceEnum_unknownDefaultOpenApi;

  static Serializer<StartTenureRequestSource_Enum> get serializer => _$startTenureRequestSourceEnumSerializer;

  const StartTenureRequestSource_Enum._(String name): super(name);

  static BuiltSet<StartTenureRequestSource_Enum> get values => _$startTenureRequestSourceEnumValues;
  static StartTenureRequestSource_Enum valueOf(String name) => _$startTenureRequestSourceEnumValueOf(name);
}

