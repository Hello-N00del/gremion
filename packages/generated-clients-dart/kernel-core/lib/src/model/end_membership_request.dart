//
// AUTO-GENERATED FILE, DO NOT MODIFY!
//

// ignore_for_file: unused_element
import 'package:gremion_kernel_core_client/src/model/basis.dart';
import 'package:built_collection/built_collection.dart';
import 'package:gremion_kernel_core_client/src/model/date.dart';
import 'package:built_value/built_value.dart';
import 'package:built_value/serializer.dart';

part 'end_membership_request.g.dart';

/// EndMembershipRequest
///
/// Properties:
/// * [endReason] - Default: removed for an end now, term_end for a planned end.
/// * [endedOn] - A planned end: the last day. Live to the end of that day.
/// * [now] - End now: today's date and the instant, so every right ends on the very next request. Give endedOn or now.
/// * [basis] 
@BuiltValue()
abstract class EndMembershipRequest implements Built<EndMembershipRequest, EndMembershipRequestBuilder> {
  /// Default: removed for an end now, term_end for a planned end.
  @BuiltValueField(wireName: r'endReason')
  EndMembershipRequestEndReasonEnum? get endReason;
  // enum endReasonEnum {  term_end,  resigned,  removed,  data_correction,  };

  /// A planned end: the last day. Live to the end of that day.
  @BuiltValueField(wireName: r'endedOn')
  Date? get endedOn;

  /// End now: today's date and the instant, so every right ends on the very next request. Give endedOn or now.
  @BuiltValueField(wireName: r'now')
  bool? get now;

  @BuiltValueField(wireName: r'basis')
  Basis? get basis;

  EndMembershipRequest._();

  factory EndMembershipRequest([void updates(EndMembershipRequestBuilder b)]) = _$EndMembershipRequest;

  @BuiltValueHook(initializeBuilder: true)
  static void _defaults(EndMembershipRequestBuilder b) => b;

  @BuiltValueSerializer(custom: true)
  static Serializer<EndMembershipRequest> get serializer => _$EndMembershipRequestSerializer();
}

class _$EndMembershipRequestSerializer implements PrimitiveSerializer<EndMembershipRequest> {
  @override
  final Iterable<Type> types = const [EndMembershipRequest, _$EndMembershipRequest];

  @override
  final String wireName = r'EndMembershipRequest';

  Iterable<Object?> _serializeProperties(
    Serializers serializers,
    EndMembershipRequest object, {
    FullType specifiedType = FullType.unspecified,
  }) sync* {
    if (object.endReason != null) {
      yield r'endReason';
      yield serializers.serialize(
        object.endReason,
        specifiedType: const FullType(EndMembershipRequestEndReasonEnum),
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
    EndMembershipRequest object, {
    FullType specifiedType = FullType.unspecified,
  }) {
    return _serializeProperties(serializers, object, specifiedType: specifiedType).toList();
  }

  void _deserializeProperties(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
    required List<Object?> serializedList,
    required EndMembershipRequestBuilder result,
    required List<Object?> unhandled,
  }) {
    for (var i = 0; i < serializedList.length; i += 2) {
      final key = serializedList[i] as String;
      final value = serializedList[i + 1];
      switch (key) {
        case r'endReason':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(EndMembershipRequestEndReasonEnum),
          ) as EndMembershipRequestEndReasonEnum;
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
  EndMembershipRequest deserialize(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
  }) {
    final result = EndMembershipRequestBuilder();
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

class EndMembershipRequestEndReasonEnum extends EnumClass {

  /// Default: removed for an end now, term_end for a planned end.
  @BuiltValueEnumConst(wireName: r'term_end')
  static const EndMembershipRequestEndReasonEnum termEnd = _$endMembershipRequestEndReasonEnum_termEnd;
  /// Default: removed for an end now, term_end for a planned end.
  @BuiltValueEnumConst(wireName: r'resigned')
  static const EndMembershipRequestEndReasonEnum resigned = _$endMembershipRequestEndReasonEnum_resigned;
  /// Default: removed for an end now, term_end for a planned end.
  @BuiltValueEnumConst(wireName: r'removed')
  static const EndMembershipRequestEndReasonEnum removed = _$endMembershipRequestEndReasonEnum_removed;
  /// Default: removed for an end now, term_end for a planned end.
  @BuiltValueEnumConst(wireName: r'data_correction')
  static const EndMembershipRequestEndReasonEnum dataCorrection = _$endMembershipRequestEndReasonEnum_dataCorrection;
  /// Default: removed for an end now, term_end for a planned end.
  @BuiltValueEnumConst(wireName: r'unknown_default_open_api', fallback: true)
  static const EndMembershipRequestEndReasonEnum unknownDefaultOpenApi = _$endMembershipRequestEndReasonEnum_unknownDefaultOpenApi;

  static Serializer<EndMembershipRequestEndReasonEnum> get serializer => _$endMembershipRequestEndReasonEnumSerializer;

  const EndMembershipRequestEndReasonEnum._(String name): super(name);

  static BuiltSet<EndMembershipRequestEndReasonEnum> get values => _$endMembershipRequestEndReasonEnumValues;
  static EndMembershipRequestEndReasonEnum valueOf(String name) => _$endMembershipRequestEndReasonEnumValueOf(name);
}

