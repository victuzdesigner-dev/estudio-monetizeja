import json
import unittest

from inteligente import chat_ao_vivo, escolher_momentos, legendas_json3


def calor(duracao, picos):
    """A 100-bucket heatmap that is flat except for the given (second, value) peaks."""
    largura = duracao / 100
    faixas = [{'start_time': i * largura, 'end_time': (i + 1) * largura, 'value': 0.1} for i in range(100)]
    for segundo, valor in picos:
        faixas[int(segundo // largura)]['value'] = valor
    return faixas


class EscolherMomentos(unittest.TestCase):
    def test_heatmap_define_os_momentos_e_ordena_por_tempo(self):
        momentos = escolher_momentos(3600, 2, 30, calor(3600, [(2000, 1.0), (900, 0.8)]))
        self.assertEqual(len(momentos), 2)
        self.assertLess(momentos[0]['inicio'], momentos[1]['inicio'])
        self.assertTrue(850 <= momentos[0]['inicio'] <= 950)
        self.assertTrue(1950 <= momentos[1]['inicio'] <= 2040)
        self.assertEqual(max(m['nota'] for m in momentos), 100)

    def test_sem_sinal_alem_da_fala_nao_inventa_momentos(self):
        legendas = [(t, t + 3, 'uma frase comum qualquer') for t in range(0, 1200, 4)]
        self.assertEqual(escolher_momentos(1200, 3, 30), [])
        self.assertEqual(escolher_momentos(1200, 3, 30, legendas=legendas), [])

    def test_risada_vira_momento_e_titulo_e_a_frase_antes_dela(self):
        legendas = [(t, t + 3, 'conversa normal sobre o dia.') for t in range(0, 1200, 4) if not 696 <= t <= 712]
        legendas += [(700, 703, '>> Ele caiu da cadeira no meio do programa.'), (704, 706, '[risadas]'), (706, 708, 'kkkkk')]
        legendas.sort()
        [momento] = escolher_momentos(1200, 1, 30, legendas=legendas)
        self.assertTrue(670 <= momento['inicio'] <= 706)
        self.assertEqual(momento['titulo'], 'Ele caiu da cadeira no meio do programa.')

    def test_chat_e_adiantado_e_momentos_ficam_separados(self):
        chat = [(1508 + i / 10, 'KKKKKK 😂') for i in range(200)] + [(1530 + i / 10, 'caraca') for i in range(100)]
        chat += [(t + i / 10, 'kkk') for t in (400, 2600) for i in range(150)]
        momentos = escolher_momentos(3600, 3, 30, chat=chat)
        self.assertEqual(len(momentos), 3)
        self.assertTrue(any(1470 <= m['inicio'] <= 1505 for m in momentos))
        inicios = [m['inicio'] for m in momentos]
        self.assertTrue(all(b - a >= 60 for a, b in zip(inicios, inicios[1:])))

    def test_com_sinal_fraco_devolve_menos_momentos_do_que_o_pedido(self):
        chat = [(1508 + i / 10, 'KKKKKK') for i in range(200)]
        self.assertEqual(len(escolher_momentos(3600, 5, 30, chat=chat)), 1)

    def test_corte_comeca_no_inicio_de_uma_frase(self):
        legendas = [(t + 0.7, t + 4.2, 'frase') for t in range(0, 1200, 5)]
        [momento] = escolher_momentos(1200, 1, 30, calor(1200, [(600, 1.0)]), legendas)
        self.assertIn(round(momento['inicio'] - 0.7, 2) % 5, (0, 0.0))


class Leitura(unittest.TestCase):
    def test_json3_do_youtube(self):
        texto = json.dumps({'events': [{'tStartMs': 1500, 'dDurationMs': 2000, 'segs': [{'utf8': 'olá'}, {'utf8': ' mundo\n'}]},
                                       {'tStartMs': 4000, 'dDurationMs': 10, 'segs': [{'utf8': '\n'}]}, {'tStartMs': 5000}]})
        self.assertEqual(legendas_json3(texto), [(1.5, 3.5, 'olá mundo')])

    def test_chat_replay_do_ytdlp(self):
        linha = {'replayChatItemAction': {'videoOffsetTimeMsec': '61000', 'actions': [{'addChatItemAction': {'item': {
            'liveChatTextMessageRenderer': {'message': {'runs': [{'text': 'kkkk '}, {'emoji': {'emojiId': '😂'}}]}}}}}]}}
        self.assertEqual(chat_ao_vivo([json.dumps(linha), 'lixo', '{}']), [(61.0, 'kkkk 😂')])


if __name__ == '__main__':
    unittest.main()
