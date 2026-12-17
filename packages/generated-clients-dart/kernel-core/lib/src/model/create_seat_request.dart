//
// AUTO-GENERATED FILE, DO NOT MODIFY!
//

// ignore_for_file: unused_element
import 'package:built_collection/built_collection.dart';
import 'package:built_value/built_value.dart';
import 'package:built_value/serializer.dart';

part 'create_seat_request.g.dart';

/// CreateSeatRequest
///
/// Properties:
/// * [orgUnitId] 
/// * [title] 
/// * [seatKind] 
/// * [fillMode] 
/// * [voting] 
/// * [holderCardinality] 
/// * [delegatingBodyId] 
/// * [graceDays] 
/// * [templateKey] - A built-in role whose rights are the starting set of the office's own bundle.
@BuiltValue()
abstract class CreateSeatRequest implements Built<CreateSeatRequest, CreateSeatRequestBuilder> {
  @BuiltValueField(wireName: r'orgUnitId')
  String get orgUnitId;

  @BuiltValueField(wireName: r'title')
  String get title;

  @BuiltValueField(wireName: r'seatKind')
  CreateSeatRequestSeatKindEnum get seatKind;
  // enum seatKindEnum {  voting_member,  office,  advisory,  };

  @BuiltValueField(wireName: r'fillMode')
  CreateSeatRequestFillModeEnum get fillMode;
  // enum fillModeEnum {  direct_election,  delegation,  appointment,  };

  @BuiltValueField(wireName: r'voting')
  bool get voting;

  @BuiltValueField(wireName: r'holderCardinality')
  CreateSeatRequestHolderCardinalityEnum? get holderCardinality;
  // enum holderCardinalityEnum {  single,  multiple,  };

  @BuiltValueField(wireName: r'delegatingBodyId')
  String? get delegatingBodyId;

  @BuiltValueField(wireName: r'graceDays')
  int? get graceDays;

  /// A built-in role whose rights are the starting set of the office's own bundle.
  @BuiltValueField(wireName: r'templateKey')
  String? get templateKey;

  CreateSeatRequest._();

  factory CreateSeatRequest([void updates(CreateSeatRequestBuilder b)]) = _$CreateSeatRequest;

  @BuiltValueHook(initializeBuilder: true)
  static void _defaults(CreateSeatRequestBuilder b) => b;

  @BuiltValueSerializer(custom: true)
  static Serializer<CreateSeatRequest> get serializer => _$CreateSeatRequestSerializer();
}

class _$CreateSeatRequestSerializer implements PrimitiveSerializer<CreateSeatRequest> {
  @override
  final Iterable<Type> types = const [CreateSeatRequest, _$CreateSeatRequest];

  @override
  final String wireName = r'CreateSeatRequest';

  Iterable<Object?> _serializeProperties(
    Serializers serializers,
    CreateSeatRequest object, {
    FullType specifiedType = FullType.unspecified,
  }) sync* {
    yield r'orgUnitId';
    yield serializers.serialize(
      object.orgUnitId,
      specifiedType: const FullType(String),
    );
    yield r'title';
    yield serializers.serialize(
      object.title,
      specifiedType: const FullType(String),
    );
    yield r'seatKind';
    yield serializers.serialize(
      object.seatKind,
      specifiedType: const FullType(CreateSeatRequestSeatKindEnum),
    );
    yield r'fillMode';
    yield serializers.serialize(
      object.fillMode,
      specifiedType: const FullType(CreateSeatRequestFillModeEnum),
    );
    yield r'voting';
    yield serializers.serialize(
      object.voting,
      specifiedType: const FullType(bool),
    );
    if (object.holderCardinality != null) {
      yield r'holderCardinality';
      yield serializers.serialize(
        object.holderCardinality,
        specifiedType: const FullType(CreateSeatRequestHolderCardinalityEnum),
      );
    }
    if (object.delegatingBodyId != null) {
      yield r'delegatingBodyId';
      yield serializers.serialize(
        object.delegatingBodyId,
        specifiedType: const FullType.nullable(String),
      );
    }
    if (object.graceDays != null) {
      yield r'graceDays';
      yield serializers.serialize(
        object.graceDays,
        specifiedType: const FullType(int),
      );
    }
    if (object.templateKey != null) {
      yield r'templateKey';
      yield serializers.serialize(
        object.templateKey,
        specifiedType: const FullType(String),
      );
    }
  }

  @override
  Object serialize(
    Serializers serializers,
    CreateSeatRequest object, {
    FullType specifiedType = FullType.unspecified,
  }) {
    return _serializeProperties(serializers, object, specifiedType: specifiedType).toList();
  }

  void _deserializeProperties(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
    required List<Object?> serializedList,
    required CreateSeatRequestBuilder result,
    required List<Object?> unhandled,
  }) {
    for (var i = 0; i < serializedList.length; i += 2) {
      final key = serializedList[i] as String;
      final value = serializedList[i + 1];
      switch (key) {
        case r'orgUnitId':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.orgUnitId = valueDes;
          break;
        case r'title':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.title = valueDes;
          break;
        case r'seatKind':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(CreateSeatRequestSeatKindEnum),
          ) as CreateSeatRequestSeatKindEnum;
          result.seatKind = valueDes;
          break;
        case r'fillMode':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(CreateSeatRequestFillModeEnum),
          ) as CreateSeatRequestFillModeEnum;
          result.fillMode = valueDes;
          break;
        case r'voting':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(bool),
          ) as bool;
          result.voting = valueDes;
          break;
        case r'holderCardinality':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(CreateSeatRequestHolderCardinalityEnum),
          ) as CreateSeatRequestHolderCardinalityEnum;
          result.holderCardinality = valueDes;
          break;
        case r'delegatingBodyId':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType.nullable(String),
          ) as String?;
          if (valueDes == null) continue;
          result.delegatingBodyId = valueDes;
          break;
        case r'graceDays':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(int),
          ) as int;
          result.graceDays = valueDes;
          break;
        case r'templateKey':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.templateKey = valueDes;
          break;
        default:
          unhandled.add(key);
          unhandled.add(value);
          break;
      }
    }
  }

  @override
  CreateSeatRequest deserialize(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
  }) {
    final result = CreateSeatRequestBuilder();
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

class CreateSeatRequestSeatKindEnum extends EnumClass {

  @BuiltValueEnumConst(wireName: r'voting_member')
  static const CreateSeatRequestSeatKindEnum votingMember = _$createSeatRequestSeatKindEnum_votingMember;
  @BuiltValueEnumConst(wireName: r'office')
  static const CreateSeatRequestSeatKindEnum office = _$createSeatRequestSeatKindEnum_office;
  @BuiltValueEnumConst(wireName: r'advisory')
  static const CreateSeatRequestSeatKindEnum advisory = _$createSeatRequestSeatKindEnum_advisory;
  @BuiltValueEnumConst(wireName: r'unknown_default_open_api', fallback: true)
  static const CreateSeatRequestSeatKindEnum unknownDefaultOpenApi = _$createSeatRequestSeatKindEnum_unknownDefaultOpenApi;

  static Serializer<CreateSeatRequestSeatKindEnum> get serializer => _$createSeatRequestSeatKindEnumSerializer;

  const CreateSeatRequestSeatKindEnum._(String name): super(name);

  static BuiltSet<CreateSeatRequestSeatKindEnum> get values => _$createSeatRequestSeatKindEnumValues;
  static CreateSeatRequestSeatKindEnum valueOf(String name) => _$createSeatRequestSeatKindEnumValueOf(name);
}

class CreateSeatRequestFillModeEnum extends EnumClass {

  @BuiltValueEnumConst(wireName: r'direct_election')
  static const CreateSeatRequestFillModeEnum directElection = _$createSeatRequestFillModeEnum_directElection;
  @BuiltValueEnumConst(wireName: r'delegation')
  static const CreateSeatRequestFillModeEnum delegation = _$createSeatRequestFillModeEnum_delegation;
  @BuiltValueEnumConst(wireName: r'appointment')
  static const CreateSeatRequestFillModeEnum appointment = _$createSeatRequestFillModeEnum_appointment;
  @BuiltValueEnumConst(wireName: r'unknown_default_open_api', fallback: true)
  static const CreateSeatRequestFillModeEnum unknownDefaultOpenApi = _$createSeatRequestFillModeEnum_unknownDefaultOpenApi;

  static Serializer<CreateSeatRequestFillModeEnum> get serializer => _$createSeatRequestFillModeEnumSerializer;

  const CreateSeatRequestFillModeEnum._(String name): super(name);

  static BuiltSet<CreateSeatRequestFillModeEnum> get values => _$createSeatRequestFillModeEnumValues;
  static CreateSeatRequestFillModeEnum valueOf(String name) => _$createSeatRequestFillModeEnumValueOf(name);
}

class CreateSeatRequestHolderCardinalityEnum extends EnumClass {

  @BuiltValueEnumConst(wireName: r'single')
  static const CreateSeatRequestHolderCardinalityEnum single = _$createSeatRequestHolderCardinalityEnum_single;
  @BuiltValueEnumConst(wireName: r'multiple')
  static const CreateSeatRequestHolderCardinalityEnum multiple = _$createSeatRequestHolderCardinalityEnum_multiple;
  @BuiltValueEnumConst(wireName: r'unknown_default_open_api', fallback: true)
  static const CreateSeatRequestHolderCardinalityEnum unknownDefaultOpenApi = _$createSeatRequestHolderCardinalityEnum_unknownDefaultOpenApi;

  static Serializer<CreateSeatRequestHolderCardinalityEnum> get serializer => _$createSeatRequestHolderCardinalityEnumSerializer;

  const CreateSeatRequestHolderCardinalityEnum._(String name): super(name);

  static BuiltSet<CreateSeatRequestHolderCardinalityEnum> get values => _$createSeatRequestHolderCardinalityEnumValues;
  static CreateSeatRequestHolderCardinalityEnum valueOf(String name) => _$createSeatRequestHolderCardinalityEnumValueOf(name);
}

