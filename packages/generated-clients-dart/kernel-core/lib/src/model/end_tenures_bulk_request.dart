//
// AUTO-GENERATED FILE, DO NOT MODIFY!
//

// ignore_for_file: unused_element
import 'package:gremion_kernel_core_client/src/model/basis.dart';
import 'package:built_collection/built_collection.dart';
import 'package:gremion_kernel_core_client/src/model/date.dart';
import 'package:built_value/built_value.dart';
import 'package:built_value/serializer.dart';

part 'end_tenures_bulk_request.g.dart';

/// EndTenuresBulkRequest
///
/// Properties:
/// * [tenureIds] 
/// * [endReason] - Default: removed for an end now, term_end for a planned end.
/// * [endedOn] 
/// * [now] 
/// * [basis] 
@BuiltValue()
abstract class EndTenuresBulkRequest implements Built<EndTenuresBulkRequest, EndTenuresBulkRequestBuilder> {
  @BuiltValueField(wireName: r'tenureIds')
  BuiltList<String> get tenureIds;

  /// Default: removed for an end now, term_end for a planned end.
  @BuiltValueField(wireName: r'endReason')
  EndTenuresBulkRequestEndReasonEnum? get endReason;
  // enum endReasonEnum {  term_end,  resigned,  removed,  succeeded,  data_correction,  };

  @BuiltValueField(wireName: r'endedOn')
  Date? get endedOn;

  @BuiltValueField(wireName: r'now')
  bool? get now;

  @BuiltValueField(wireName: r'basis')
  Basis? get basis;

  EndTenuresBulkRequest._();

  factory EndTenuresBulkRequest([void updates(EndTenuresBulkRequestBuilder b)]) = _$EndTenuresBulkRequest;

  @BuiltValueHook(initializeBuilder: true)
  static void _defaults(EndTenuresBulkRequestBuilder b) => b;

  @BuiltValueSerializer(custom: true)
  static Serializer<EndTenuresBulkRequest> get serializer => _$EndTenuresBulkRequestSerializer();
}

class _$EndTenuresBulkRequestSerializer implements PrimitiveSerializer<EndTenuresBulkRequest> {
  @override
  final Iterable<Type> types = const [EndTenuresBulkRequest, _$EndTenuresBulkRequest];

  @override
  final String wireName = r'EndTenuresBulkRequest';

  Iterable<Object?> _serializeProperties(
    Serializers serializers,
    EndTenuresBulkRequest object, {
    FullType specifiedType = FullType.unspecified,
  }) sync* {
    yield r'tenureIds';
    yield serializers.serialize(
      object.tenureIds,
      specifiedType: const FullType(BuiltList, [FullType(String)]),
    );
    if (object.endReason != null) {
      yield r'endReason';
      yield serializers.serialize(
        object.endReason,
        specifiedType: const FullType(EndTenuresBulkRequestEndReasonEnum),
      );
    }
    if (object.endedOn != null) {
      yield r'endedOn';
      yield serializers.serialize(
        object.endedOn,
        specifiedType: const FullType(Date),
      );
    }
    if (object.now != null) {
      yield r'now';
      yield serializers.serialize(
        object.now,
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
    EndTenuresBulkRequest object, {
    FullType specifiedType = FullType.unspecified,
  }) {
    return _serializeProperties(serializers, object, specifiedType: specifiedType).toList();
  }

  void _deserializeProperties(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
    required List<Object?> serializedList,
    required EndTenuresBulkRequestBuilder result,
    required List<Object?> unhandled,
  }) {
    for (var i = 0; i < serializedList.length; i += 2) {
      final key = serializedList[i] as String;
      final value = serializedList[i + 1];
      switch (key) {
        case r'tenureIds':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(BuiltList, [FullType(String)]),
          ) as BuiltList<String>;
          result.tenureIds.replace(valueDes);
          break;
        case r'endReason':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(EndTenuresBulkRequestEndReasonEnum),
          ) as EndTenuresBulkRequestEndReasonEnum;
          result.endReason = valueDes;
          break;
        case r'endedOn':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(Date),
          ) as Date;
          result.endedOn = valueDes;
          break;
        case r'now':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(bool),
          ) as bool;
          result.now = valueDes;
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
  EndTenuresBulkRequest deserialize(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
  }) {
    final result = EndTenuresBulkRequestBuilder();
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

class EndTenuresBulkRequestEndReasonEnum extends EnumClass {

  /// Default: removed for an end now, term_end for a planned end.
  @BuiltValueEnumConst(wireName: r'term_end')
  static const EndTenuresBulkRequestEndReasonEnum termEnd = _$endTenuresBulkRequestEndReasonEnum_termEnd;
  /// Default: removed for an end now, term_end for a planned end.
  @BuiltValueEnumConst(wireName: r'resigned')
  static const EndTenuresBulkRequestEndReasonEnum resigned = _$endTenuresBulkRequestEndReasonEnum_resigned;
  /// Default: removed for an end now, term_end for a planned end.
  @BuiltValueEnumConst(wireName: r'removed')
  static const EndTenuresBulkRequestEndReasonEnum removed = _$endTenuresBulkRequestEndReasonEnum_removed;
  /// Default: removed for an end now, term_end for a planned end.
  @BuiltValueEnumConst(wireName: r'succeeded')
  static const EndTenuresBulkRequestEndReasonEnum succeeded = _$endTenuresBulkRequestEndReasonEnum_succeeded;
  /// Default: removed for an end now, term_end for a planned end.
  @BuiltValueEnumConst(wireName: r'data_correction')
  static const EndTenuresBulkRequestEndReasonEnum dataCorrection = _$endTenuresBulkRequestEndReasonEnum_dataCorrection;
  /// Default: removed for an end now, term_end for a planned end.
  @BuiltValueEnumConst(wireName: r'unknown_default_open_api', fallback: true)
  static const EndTenuresBulkRequestEndReasonEnum unknownDefaultOpenApi = _$endTenuresBulkRequestEndReasonEnum_unknownDefaultOpenApi;

  static Serializer<EndTenuresBulkRequestEndReasonEnum> get serializer => _$endTenuresBulkRequestEndReasonEnumSerializer;

  const EndTenuresBulkRequestEndReasonEnum._(String name): super(name);

  static BuiltSet<EndTenuresBulkRequestEndReasonEnum> get values => _$endTenuresBulkRequestEndReasonEnumValues;
  static EndTenuresBulkRequestEndReasonEnum valueOf(String name) => _$endTenuresBulkRequestEndReasonEnumValueOf(name);
}

